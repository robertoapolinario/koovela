import { sql, type Kysely } from 'kysely';
import { applyPending, applyTableGrants, db as migratorDb, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { MigrationRunKind, MigrationRunStatus, TenancyDb, TenantState } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { TENANCY_EXCHANGE, type Actor } from '../lifecycle/state-machine.ts';
import { suspendLagging } from '../lifecycle/version-lag.ts';
import { assertContractGate, contractBlocks, type ContractBlock } from './contract-gate.ts';
import { describeFailure, MigrationTimeout, recordTenantOutcome, versionsIn, type TenantAttempt } from './tenant-result.ts';

/**
 * Orquestrador de migração multi-schema (spec 002, T042; research R4; REQ-TEN-030..035).
 *
 * Uma execução por ambiente: `GET_LOCK('koovela:migration:<env>')` numa conexão presa durante toda
 * a execução, mais a linha `migration_run` em `running` (índice único por ambiente). Ordem:
 *   globais (T065) → canário (só `active`, 5% com mínimo 1; REQ-TEN-034) → demais (`active`,
 *   `migration_pending`, `suspended`, `archived`).
 * `provisioning` e `provisioning_failed` ficam fora: recebem a versão atual pela baseline.
 * Falha no canário → `canary_failed` e nada nos demais. Falha num tenant fora do canário não para
 * os outros (REQ-TEN-033). Paralelismo `MIGRATION_PARALLELISM` (8) e tempo limite por tenant
 * (5 min). Contadores e `heartbeat_at` a cada tenant (data-model.md `migration_run`).
 */
export const DEFAULT_PARALLELISM = 8;
export const DEFAULT_TENANT_TIMEOUT_MS = 5 * 60_000;
export const DEFAULT_CANARY_PERCENT = 5;
export const TARGET_STATES: readonly TenantState[] = ['active', 'migration_pending', 'suspended', 'archived'];

export const migrationLockName = (environment: string): string => `koovela:migration:${environment}`;

/** Tamanho do canário: `percent`% dos ativos, arredondado para cima, mínimo 1 (data-model.md `migration_run.canary_size`). */
export function canarySize(activeTenants: number, percent = DEFAULT_CANARY_PERCENT): number {
  if (activeTenants <= 0) return 0;
  return Math.min(activeTenants, Math.max(1, Math.ceil((activeTenants * percent) / 100)));
}

export interface MigrationDeps {
  /** Conexão do `tenancy` (svc_tenancy) em `koovela_platform`. */
  readonly db: Kysely<TenancyDb>;
  /** Credencial do executor (`koovela_migrator`). */
  readonly migrator: DbAccess;
  /** Migrações de schema de tenant de todos os domínios do repositório. */
  readonly migrations: readonly LoadedMigration[];
  readonly environment: string;
  /** Quem iniciou (id técnico; data-model.md `migration_run.started_by`). */
  readonly actor: Actor;
  readonly parallelism?: number;
  readonly tenantTimeoutMs?: number;
  readonly canaryPercent?: number;
  /**
   * Espaços globais, antes de qualquer tenant (US6, T065/T066). Roda antes da trava do ambiente:
   * num ambiente do zero, o `koovela_platform` (onde mora a trava e o registro) ainda não existe.
   */
  readonly globals?: () => Promise<void>;
  /** Ponto de injeção de falha (testes e `--inject-failure-tenant` em local/test). */
  readonly fault?: (tenantId: string, m: LoadedMigration) => void | Promise<void>;
  readonly onTenantDone?: (tenantId: string, result: 'succeeded' | 'failed') => void;
}

export interface RunSummary {
  readonly run_id: string;
  readonly kind: MigrationRunKind;
  readonly status: MigrationRunStatus;
  readonly target: Readonly<Record<string, number>>;
  readonly canary: readonly string[];
  readonly succeeded: number;
  readonly failed: number;
  readonly pending: number;
  /** `contract` deixadas para a execução seguinte (`deferBlockedContracts`). */
  readonly deferredContracts?: readonly ContractBlock[];
}

export interface TenantRow {
  readonly tenantId: string;
  readonly schema: string;
  readonly state: TenantState;
}

/** Último número de cada domínio nas migrações (data-model.md `migration_run.target`). */
export function targetOf(migrations: readonly LoadedMigration[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of migrations) out[m.domain] = Math.max(out[m.domain] ?? 0, m.version);
  return out;
}

export const selectMigrations = (all: readonly LoadedMigration[], domain?: string): LoadedMigration[] => {
  const out = all.filter((m) => m.space === 'tenant' && (domain === undefined || m.domain === domain));
  if (domain !== undefined && out.length === 0) throw new AppError('tenancy.migration_domain_unknown', 422, { vars: { domain } });
  return out;
};

export async function targetTenants(db: Kysely<TenancyDb>): Promise<TenantRow[]> {
  const rows = await db.selectFrom('tenancy_tenant').select(['tenant_id', 'schema_name', 'state']).where('state', 'in', [...TARGET_STATES]).orderBy('tenant_id').execute();
  return rows.map((r) => ({ tenantId: binToUuid(r.tenant_id), schema: r.schema_name, state: r.state }));
}

/** Canário: os primeiros ativos, em ordem de `tenant_id` (UUIDv7: os mais antigos). */
export function splitCanary(tenants: readonly TenantRow[], percent = DEFAULT_CANARY_PERCENT): { canary: TenantRow[]; rest: TenantRow[] } {
  const active = tenants.filter((t) => t.state === 'active');
  const canary = active.slice(0, canarySize(active.length, percent));
  return { canary, rest: tenants.filter((t) => !canary.includes(t)) };
}

// --- trava e linha da execução -------------------------------------------------------------------

/** Pool do executor para uma execução inteira: uma conexão por tenant em andamento, mais folga. */
export interface RunPool {
  readonly pool: Kysely<unknown>;
}

/**
 * Roda `fn` com a trava de migração do ambiente e um pool do executor aberto só para a execução.
 * Outra execução no ar → `tenancy.migration_run_in_progress`.
 */
export async function withRunLock<T>(deps: Pick<MigrationDeps, 'db' | 'environment' | 'migrator' | 'parallelism'>, fn: (exec: RunPool) => Promise<T>): Promise<T> {
  const name = migrationLockName(deps.environment);
  return deps.db.connection().execute(async (conn) => {
    const got = await sql<{ got: number | null }>`SELECT GET_LOCK(${name}, 0) AS got`.execute(conn);
    if (Number(got.rows[0]?.got) !== 1) throw new AppError('tenancy.migration_run_in_progress', 409, { vars: { environment: deps.environment } });
    const pool = migratorDb(deps.migrator, undefined, (deps.parallelism ?? DEFAULT_PARALLELISM) + 2);
    try {
      return await fn({ pool });
    } finally {
      await pool.destroy();
      await sql`SELECT RELEASE_LOCK(${name})`.execute(conn);
    }
  });
}

async function publishRun(
  trx: Kysely<TenancyDb>,
  runId: string,
  kind: MigrationRunKind,
  status: MigrationRunStatus,
  counters: { succeeded: number; failed: number; pending: number },
  actor: Actor,
): Promise<void> {
  const event_type = status === 'running' ? 'tenancy.migration_run.started.v1' : status === 'completed' || status === 'completed_with_failures' ? 'tenancy.migration_run.completed.v1' : 'tenancy.migration_run.failed.v1';
  const env = createEnvelope({
    event_type,
    data: { run_id: runId, kind, status, ...counters },
    correlation_id: runId,
    actor: actor.type === 'service' ? { type: 'system', id: `service:${actor.id}` } : { type: actor.type, id: actor.id },
    tenant_id: null,
  });
  await enqueue(trx, DOMAIN, TENANCY_EXCHANGE, env);
}

async function openRun(deps: MigrationDeps, runId: string, kind: MigrationRunKind, target: Readonly<Record<string, number>>, canary: number, tenantCount: number): Promise<void> {
  const now = new Date();
  await deps.db.transaction().execute(async (trx) => {
    // Com a trava na mão, uma linha `running` do ambiente é de uma execução que morreu (o processo
    // dela soltou a trava ao cair). Fecha como `failed` para liberar o índice único.
    await trx.updateTable('tenancy_migration_run').set({ status: 'failed', finished_at: now }).where('environment', '=', deps.environment).where('status', '=', 'running').execute();
    await trx
      .insertInto('tenancy_migration_run')
      .values({
        run_id: uuidToBin(runId),
        environment: deps.environment,
        kind,
        target: JSON.stringify(target),
        canary_size: canary,
        status: 'running',
        succeeded: 0,
        failed: 0,
        pending: tenantCount,
        started_by: deps.actor.id,
        started_at: now,
        heartbeat_at: now,
      })
      .execute();
    await publishRun(trx, runId, kind, 'running', { succeeded: 0, failed: 0, pending: tenantCount }, deps.actor);
  });
}

async function bump(db: Kysely<TenancyDb>, runId: string, result: 'succeeded' | 'failed'): Promise<void> {
  await db
    .updateTable('tenancy_migration_run')
    .set((eb) => ({
      [result]: eb(result, '+', 1),
      pending: sql<number>`GREATEST(pending - 1, 0)`,
      heartbeat_at: new Date(),
    }))
    .where('run_id', '=', uuidToBin(runId))
    .execute();
}

async function finishRun(deps: MigrationDeps, runId: string, kind: MigrationRunKind, status: MigrationRunStatus): Promise<{ succeeded: number; failed: number; pending: number }> {
  return deps.db.transaction().execute(async (trx) => {
    const now = new Date();
    await trx.updateTable('tenancy_migration_run').set({ status, finished_at: now, heartbeat_at: now }).where('run_id', '=', uuidToBin(runId)).execute();
    const row = await trx.selectFrom('tenancy_migration_run').select(['succeeded', 'failed', 'pending']).where('run_id', '=', uuidToBin(runId)).executeTakeFirstOrThrow();
    const counters = { succeeded: Number(row.succeeded), failed: Number(row.failed), pending: Number(row.pending) };
    await publishRun(trx, runId, kind, status, counters, deps.actor);
    return counters;
  });
}

// --- execução ------------------------------------------------------------------------------------

async function pool<T>(items: readonly T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new MigrationTimeout(ms)), ms)))]).finally(() => clearTimeout(timer));
}

const domainsOf = (ms: readonly LoadedMigration[]) => [...new Set(ms.map((m) => m.domain))];

/**
 * Aplica as migrações pendentes num tenant e reaplica os grants por tabela (uma migração pode criar
 * tabela nova). Nunca lança: a falha volta como `failure`, com código e posição.
 */
export async function applyToTenant(deps: MigrationDeps, exec: RunPool, migrations: readonly LoadedMigration[], t: TenantRow): Promise<TenantAttempt> {
  const started = performance.now();
  const before = await versionsIn(exec, t.schema);
  let at: LoadedMigration | undefined;
  try {
    const work = async () => {
      const applied = await applyPending(exec, t.schema, migrations, {
        onStart: async (m) => {
          at = m;
          await deps.fault?.(t.tenantId, m);
        },
      });
      if (applied.length > 0) await grantTables(deps, exec, t.schema);
    };
    await withTimeout(work(), deps.tenantTimeoutMs ?? DEFAULT_TENANT_TIMEOUT_MS);
    return { before, after: await versionsIn(exec, t.schema), durationMs: performance.now() - started };
  } catch (e) {
    const after = await versionsIn(exec, t.schema).catch(() => before);
    return { before, after, failure: describeFailure(e, at, migrations[0]?.domain ?? 'unknown'), durationMs: performance.now() - started };
  }
}

export async function grantTables(deps: Pick<MigrationDeps, 'migrations'>, exec: RunPool, schema: string): Promise<void> {
  await applyTableGrants(exec.pool, schema, { domains: domainsOf(deps.migrations), appendOnly: new Set(deps.migrations.flatMap((m) => m.appendOnly)) });
}

export interface RunPlan {
  readonly kind: MigrationRunKind;
  readonly target: Readonly<Record<string, number>>;
  readonly canary: readonly TenantRow[];
  readonly rest: readonly TenantRow[];
  readonly attempt: (t: TenantRow) => Promise<TenantAttempt>;
  /** Suspender por atraso ao fim (apply e reprocess; REQ-TEN-037). */
  readonly checkLag: boolean;
}

/** Executa um plano já com a trava na mão. */
export async function executeRun(deps: MigrationDeps, plan: RunPlan): Promise<RunSummary> {
  const runId = newId();
  const tenantCount = plan.canary.length + plan.rest.length;
  await openRun(deps, runId, plan.kind, plan.target, plan.canary.length, tenantCount);
  let failedTenants = 0;
  const one = async (t: TenantRow) => {
    const a = await plan.attempt(t);
    const result = await recordTenantOutcome(deps.db, { ...a, runId, kind: plan.kind, tenantId: t.tenantId, target: plan.target, actor: deps.actor, correlationId: runId });
    if (result === 'failed') failedTenants++;
    await bump(deps.db, runId, result);
    deps.onTenantDone?.(t.tenantId, result);
  };
  const parallelism = deps.parallelism ?? DEFAULT_PARALLELISM;
  let status: MigrationRunStatus;
  try {
    await pool(plan.canary, parallelism, one);
    if (failedTenants > 0) {
      status = 'canary_failed';
    } else {
      await pool(plan.rest, parallelism, one);
      status = failedTenants > 0 ? 'completed_with_failures' : 'completed';
    }
  } catch (e) {
    await finishRun(deps, runId, plan.kind, 'failed');
    throw e;
  }
  const counters = await finishRun(deps, runId, plan.kind, status);
  if (plan.checkLag && status !== 'canary_failed') await suspendLagging(deps.db, plan.target, { actor: deps.actor, correlationId: runId });
  return { run_id: runId, kind: plan.kind, status, target: plan.target, canary: plan.canary.map((t) => t.tenantId), ...counters };
}

// --- apply ---------------------------------------------------------------------------------------

export interface MigrationPlanView {
  readonly target: Readonly<Record<string, number>>;
  readonly canary: readonly string[];
  readonly rest: number;
  /** Tenants do alvo com alguma migração pendente, pelo registro. */
  readonly behind: number;
  readonly contractBlocks: readonly ContractBlock[];
}

/** `--plan`: o que uma execução faria agora, sem aplicar nem travar. */
export async function planMigrations(deps: MigrationDeps, opts: { readonly domain?: string | undefined } = {}): Promise<MigrationPlanView> {
  const migrations = selectMigrations(deps.migrations, opts.domain);
  const target = targetOf(migrations);
  const tenants = await targetTenants(deps.db);
  const { canary, rest } = splitCanary(tenants, deps.canaryPercent);
  const ids = tenants.map((t) => uuidToBin(t.tenantId));
  const versions = ids.length === 0 ? [] : await deps.db.selectFrom('tenancy_tenant_domain_version').select(['tenant_id', 'domain', 'version']).where('tenant_id', 'in', ids).execute();
  const behind = ids.filter((id) => Object.entries(target).some(([d, v]) => Number(versions.find((x) => x.domain === d && x.tenant_id.equals(id))?.version ?? 0) < v)).length;
  return { target, canary: canary.map((t) => t.tenantId), rest: rest.length, behind, contractBlocks: await contractBlocks(deps.db, ids, migrations) };
}

/**
 * Corta, em cada domínio com `contract` bloqueada pelo portão, a própria `contract` e o que vem
 * depois dela: o que sobra são as `expand`/`migrate` que levam os tenants à versão que a `contract`
 * exige. A ordem das versões de cada domínio é mantida.
 */
export function withoutBlockedContracts(migrations: readonly LoadedMigration[], blocks: readonly ContractBlock[]): LoadedMigration[] {
  const cut = new Map<string, number>();
  for (const b of blocks) cut.set(b.domain, Math.min(cut.get(b.domain) ?? Infinity, b.version));
  return migrations.filter((m) => m.version < (cut.get(m.domain) ?? Infinity));
}

export interface RunOptions {
  readonly domain?: string | undefined;
  /**
   * Passo de release antes da troca de versão (`--defer-blocked-contracts`): em vez de recusar a
   * execução, deixa de fora a `contract` que o portão bloquearia (e o que vem depois dela no mesmo
   * domínio). O deploy roda a execução completa depois da troca, quando 100% dos tenants já estão
   * na versão nova (REQ-TEN-036): o portão continua igual e decide nas duas execuções.
   */
  readonly deferBlockedContracts?: boolean | undefined;
}

/** `pnpm koovela migrate [--domain X] [--defer-blocked-contracts]`: globais → canário → demais. */
export async function runMigrations(deps: MigrationDeps, opts: RunOptions = {}): Promise<RunSummary> {
  const all = selectMigrations(deps.migrations, opts.domain);
  await deps.globals?.();
  return withRunLock(deps, async (exec) => {
    const tenants = await targetTenants(deps.db);
    const ids = tenants.map((t) => uuidToBin(t.tenantId));
    const deferred = opts.deferBlockedContracts ? await contractBlocks(deps.db, ids, all) : [];
    const migrations = withoutBlockedContracts(all, deferred);
    assertContractGate(await contractBlocks(deps.db, ids, migrations));
    const { canary, rest } = splitCanary(tenants, deps.canaryPercent);
    const summary = await executeRun(deps, {
      kind: 'apply',
      target: targetOf(migrations),
      canary,
      rest,
      attempt: (t) => applyToTenant(deps, exec, migrations, t),
      checkLag: true,
    });
    return deferred.length > 0 ? { ...summary, deferredContracts: deferred } : summary;
  });
}

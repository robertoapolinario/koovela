import { sql, type Kysely, type Transaction } from 'kysely';
import { applyBaseline, applyTableGrants, db as migratorDb, ensureSchema, MigrationError, verifyBaselineStructure, type Baseline, type DbAccess } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { createTenant, eventTypeFor, TENANCY_EXCHANGE, transition, transitionIn, type Actor } from '../lifecycle/state-machine.ts';
import type { ProvisionCommand, ProvisioningRequestView } from '../views.ts';
import { recordAudit } from '../audit.ts';

/**
 * Provisionamento de um tenant (spec 002, T031; research R5; REQ-TEN-020..024).
 *
 * `requestProvisioning` registra o pedido, idempotente por `idempotency_key` (data-model.md
 * `provisioning_request.idempotency_key`), e publica `provisioning_requested`. `runProvisioning`
 * executa os passos com a credencial do executor (`koovela_migrator`):
 *   1. `CREATE DATABASE IF NOT EXISTS t_<hex32>`;  2. baselines;  3. `tenant_domain_version`;
 *   4. grants por tabela (T020);  5. verificação de estrutura;  6. `provisioning → active`;  7. evento.
 * Uma só execução por tenant (`GET_LOCK('koovela:provision:<tenant_id>')`); cada passo é idempotente,
 * então repetir continua de onde parou. Até 3 tentativas com backoff; na 3ª falha o tenant fica
 * `provisioning_failed` (data-model.md `provisioning_request.attempts`) e o alerta dispara.
 */
export const MAX_ATTEMPTS = 3;
export const PROVISION_STEPS = ['schema', 'baselines', 'versions', 'grants', 'verify', 'activate'] as const;
export type ProvisionStep = (typeof PROVISION_STEPS)[number];

export interface ProvisionDeps {
  /** Conexão do `tenancy` (svc_tenancy) em `koovela_platform`. */
  readonly db: Kysely<TenancyDb>;
  /** Credencial do executor, com DDL só em `t_*`, `r_*`, `o_*` e `koovela_*`. */
  readonly migrator: DbAccess;
  readonly baselines: readonly Baseline[];
  /** Ponto de injeção de falha (testes e `--inject-failure` em local/test). */
  readonly fault?: (step: ProvisionStep, attempt: number) => void | Promise<void>;
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Duração do pedido (de `started_at` a `finished_at`), para a métrica p95 (REQ-TEN-020). */
  readonly onFinished?: (outcome: 'succeeded' | 'failed', seconds: number) => void;
}

export class InjectedFailure extends Error {
  readonly code = 'provisioning_injected_failure';
}

const lockName = (tenantId: string) => `koovela:provision:${tenantId}`;

const view = (r: { request_id: Buffer; tenant_id: Buffer; status: ProvisioningRequestView['status']; attempts: number }): ProvisioningRequestView => ({
  request_id: binToUuid(r.request_id),
  tenant_id: binToUuid(r.tenant_id),
  status: r.status,
  attempts: Number(r.attempts),
});

const isRetryableTxError = (e: unknown) => {
  const code = (e as { code?: string }).code;
  return code === 'ER_DUP_ENTRY' || code === 'ER_LOCK_DEADLOCK' || code === 'ER_LOCK_WAIT_TIMEOUT';
};

/** Reenfileira o pedido (sem nova transição) para um worker retomar a execução interrompida. */
async function requeue(trx: Transaction<TenancyDb>, tenantId: string, requestId: string, correlationId: string, actor: Actor, injectFailures?: number): Promise<void> {
  const env = createEnvelope({
    event_type: eventTypeFor(null, 'provisioning'),
    data: { from_state: null, state: 'provisioning', reason_code: null, request_id: requestId, ...(injectFailures ? { inject_failures: injectFailures } : {}) },
    correlation_id: correlationId,
    actor: actor.type === 'service' ? { type: 'system', id: `service:${actor.id}` } : { type: actor.type, id: actor.id },
    tenant_id: tenantId,
  });
  await enqueue(trx, DOMAIN, TENANCY_EXCHANGE, env);
}

/**
 * Registra o pedido. A mesma chave devolve o mesmo pedido, sem novo schema (REQ-TEN-021); dois
 * pedidos simultâneos geram um só registro e uma só execução (REQ-TEN-022). Repetir um pedido não
 * concluído cujo worker não está mais rodando reenfileira a execução (retomada, REQ-TEN-024).
 */
export async function requestProvisioning(db: Kysely<TenancyDb>, cmd: ProvisionCommand): Promise<ProvisioningRequestView> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction().execute(async (trx) => {
        const view = await requestIn(trx, cmd);
        // Spec 004 (T067): mesma chave → mesmo audit_id, sem registro duplicado na repetição.
        if (cmd.audit) {
          await recordAudit(trx, {
            action: 'internal.tenancy.provision',
            actor: cmd.actor,
            tenantId: cmd.tenantId,
            target: { type: 'tenant', id: cmd.tenantId },
            ip: cmd.audit.ip,
            requestId: cmd.audit.requestId,
            correlationId: cmd.correlationId,
            idempotencyKey: cmd.idempotencyKey,
            details: { synthetic: cmd.synthetic },
          });
        }
        return view;
      });
    } catch (e) {
      if (attempt < 8 && isRetryableTxError(e)) {
        await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 20 * (attempt + 1))));
        continue;
      }
      throw e;
    }
  }
}

/** O mesmo que `requestProvisioning`, dentro de uma transação já aberta (ação da tela G03, T071). */
export const requestProvisioningIn = (trx: Transaction<TenancyDb>, cmd: ProvisionCommand): Promise<ProvisioningRequestView> => requestIn(trx, cmd);

async function requestIn(trx: Transaction<TenancyDb>, cmd: ProvisionCommand): Promise<ProvisioningRequestView> {
  const tenantBin = uuidToBin(cmd.tenantId);
  // Leitura sem trava: `FOR UPDATE` numa linha que não existe trava o intervalo do índice e põe
  // pedidos de tenants diferentes em deadlock. As chaves únicas (tenant_id, idempotency_key) decidem
  // a disputa; quem perde recebe ER_DUP_ENTRY e repete a transação, já vendo o vencedor.
  const existing = await trx.selectFrom('tenancy_provisioning_request').selectAll().where('idempotency_key', '=', cmd.idempotencyKey).executeTakeFirst();
  if (existing) {
    if (!existing.tenant_id.equals(tenantBin)) throw new AppError('tenancy.idempotency_conflict', 409);
    if (existing.status === 'pending' || existing.status === 'running') {
      const free = await sql<{ free: number | null }>`SELECT IS_FREE_LOCK(${lockName(cmd.tenantId)}) AS free`.execute(trx);
      if (Number(free.rows[0]?.free) === 1) await requeue(trx, cmd.tenantId, binToUuid(existing.request_id), cmd.correlationId, cmd.actor, cmd.injectFailures);
    }
    return view(existing);
  }
  const seen = await trx.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', tenantBin).executeTakeFirst();
  const tenant = seen && (await trx.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', tenantBin).forUpdate().executeTakeFirst());
  const requestId = newId();
  const eventData = { request_id: requestId, ...(cmd.injectFailures ? { inject_failures: cmd.injectFailures } : {}) };
  const reason = 'pedido de provisionamento';
  if (!tenant) {
    await createTenant(trx, { tenantId: cmd.tenantId, actor: cmd.actor, reason, correlationId: cmd.correlationId, synthetic: cmd.synthetic, eventData });
  } else if (tenant.state === 'provisioning_failed') {
    await transitionIn(trx, { tenantId: cmd.tenantId, to: 'provisioning', actor: cmd.actor, reason: 'novo pedido depois de falha', correlationId: cmd.correlationId, eventData });
  } else if (tenant.state === 'provisioning') {
    throw new AppError('tenancy.provisioning_in_progress', 409, { vars: { tenant_id: cmd.tenantId } });
  } else {
    throw new AppError('tenancy.transition_not_allowed', 409, { vars: { from: tenant.state, to: 'provisioning' } });
  }
  const row = { request_id: uuidToBin(requestId), tenant_id: tenantBin, idempotency_key: cmd.idempotencyKey, attempts: 0, status: 'pending' as const, last_error_code: null, started_at: null, finished_at: null };
  await trx.insertInto('tenancy_provisioning_request').values(row).execute();
  return view(row);
}

/** Código do erro sem dado de linha (data-model.md `provisioning_request.last_error_code`, até 64). */
export function errorCodeOf(step: ProvisionStep, e: unknown): string {
  const raw = e instanceof InjectedFailure ? e.code : e instanceof MigrationError ? e.code : ((e as { code?: unknown }).code ?? 'error');
  const code = typeof raw === 'string' && /^[A-Za-z0-9_]+$/.test(raw) ? raw.toLowerCase() : 'error';
  return `${step}:${code}`.slice(0, 64);
}

export type RunOutcome = 'succeeded' | 'failed' | 'retry' | 'busy' | 'done';

/** Uma tentativa de execução do pedido. `busy`: outra execução tem a trava do tenant. */
export async function runProvisioning(deps: ProvisionDeps, requestId: string): Promise<RunOutcome> {
  const reqBin = uuidToBin(requestId);
  const head = await deps.db.selectFrom('tenancy_provisioning_request').select(['tenant_id', 'status']).where('request_id', '=', reqBin).executeTakeFirst();
  if (!head) throw new AppError('tenancy.tenant_not_found', 404, { vars: { request_id: requestId } });
  if (head.status === 'succeeded' || head.status === 'failed') return 'done';
  const tenantId = binToUuid(head.tenant_id);

  return deps.db.connection().execute(async (conn) => {
    const got = await sql<{ got: number | null }>`SELECT GET_LOCK(${lockName(tenantId)}, 0) AS got`.execute(conn);
    if (Number(got.rows[0]?.got) !== 1) return 'busy';
    try {
      return await attempt(deps, reqBin, tenantId);
    } finally {
      await sql`SELECT RELEASE_LOCK(${lockName(tenantId)})`.execute(conn);
    }
  });
}

async function attempt(deps: ProvisionDeps, reqBin: Buffer, tenantId: string): Promise<RunOutcome> {
  const req = await deps.db.selectFrom('tenancy_provisioning_request').selectAll().where('request_id', '=', reqBin).executeTakeFirstOrThrow();
  if (req.status === 'succeeded' || req.status === 'failed') return 'done';
  const attemptNo = Number(req.attempts) + 1;
  const startedAt = req.started_at ?? new Date();
  await deps.db
    .updateTable('tenancy_provisioning_request')
    .set({ status: 'running', attempts: attemptNo, started_at: startedAt })
    .where('request_id', '=', reqBin)
    .execute();

  const schema = schemaNameFor(tenantId);
  const actor: Actor = { type: 'system', id: 'tenancy-provisioner' };
  const correlationId = newId();
  let step: ProvisionStep = 'schema';
  const at = async (s: ProvisionStep) => {
    step = s;
    await deps.fault?.(s, attemptNo);
  };
  const admin = migratorDb(deps.migrator);
  try {
    await at('schema');
    await ensureSchema(admin, schema);

    await at('baselines');
    for (const b of deps.baselines) await applyBaseline(deps.migrator, schema, b);

    await at('versions');
    for (const b of deps.baselines) {
      await deps.db
        .insertInto('tenancy_tenant_domain_version')
        .values({ tenant_id: uuidToBin(tenantId), domain: b.domain, version: b.version, phase: b.phase, applied_at: new Date() })
        .onDuplicateKeyUpdate({ version: b.version, phase: b.phase })
        .execute();
    }

    await at('grants');
    const domains = deps.baselines.map((b) => b.domain);
    await applyTableGrants(admin, schema, { domains, appendOnly: new Set(deps.baselines.flatMap((b) => b.appendOnly)) });

    await at('verify');
    await verifyBaselineStructure(admin, schema, deps.baselines);

    await at('activate');
    const state = await deps.db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirstOrThrow();
    if (state.state === 'provisioning') {
      const domain_versions = Object.fromEntries(deps.baselines.map((b) => [b.domain, b.version]));
      await transition(deps.db, { tenantId, to: 'active', actor, reason: 'provisionamento concluído', correlationId, eventData: { domain_versions } });
    }
    const finishedAt = new Date();
    await deps.db
      .updateTable('tenancy_provisioning_request')
      .set({ status: 'succeeded', last_error_code: null, finished_at: finishedAt })
      .where('request_id', '=', reqBin)
      .execute();
    deps.onFinished?.('succeeded', (finishedAt.getTime() - startedAt.getTime()) / 1000);
    return 'succeeded';
  } catch (e) {
    const code = errorCodeOf(step, e);
    if (attemptNo < MAX_ATTEMPTS) {
      await deps.db.updateTable('tenancy_provisioning_request').set({ status: 'pending', last_error_code: code }).where('request_id', '=', reqBin).execute();
      return 'retry';
    }
    const finishedAt = new Date();
    await deps.db.transaction().execute(async (trx) => {
      await trx.updateTable('tenancy_provisioning_request').set({ status: 'failed', last_error_code: code, finished_at: finishedAt }).where('request_id', '=', reqBin).execute();
      await transitionIn(trx, { tenantId, to: 'provisioning_failed', actor, reason: `falha no provisionamento (${code})`, correlationId, stateReason: code });
    });
    deps.onFinished?.('failed', (finishedAt.getTime() - startedAt.getTime()) / 1000);
    return 'failed';
  } finally {
    await admin.destroy();
  }
}

/** Executa até concluir ou esgotar as tentativas, com backoff exponencial entre elas. */
export async function provisionWithRetry(deps: ProvisionDeps, requestId: string): Promise<Exclude<RunOutcome, 'retry'>> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; ; i++) {
    const r = await runProvisioning(deps, requestId);
    if (r !== 'retry') return r;
    await sleep((deps.backoffMs ?? 1000) * 2 ** i);
  }
}

/** Pedido mais recente ainda não concluído de um tenant. */
export async function openRequestOf(db: Kysely<TenancyDb>, tenantId: string): Promise<string | undefined> {
  const r = await db
    .selectFrom('tenancy_provisioning_request')
    .select('request_id')
    .where('tenant_id', '=', uuidToBin(tenantId))
    .where('status', 'in', ['pending', 'running'])
    .orderBy('request_id', 'desc')
    .executeTakeFirst();
  return r ? binToUuid(r.request_id) : undefined;
}

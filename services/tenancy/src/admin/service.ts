import { sql, type Kysely, type Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { MigrationRunKind, MigrationRunStatus, TenancyDb, TenantState } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { TENANCY_EXCHANGE, transitionIn, type Actor } from '../lifecycle/state-machine.ts';
import { reactivateIn, suspendIn } from '../lifecycle/suspension.ts';
import { findByKey, recordAction } from '../ops-log.ts';
import { requestProvisioningIn } from '../provisioning/provision.ts';
import type { TenantView } from '../views.ts';

/**
 * Serviço da tela G03 (spec 002, T071; REQ-TEN-050/051; contrato `/v1/admin/tenancy/*`).
 *
 * Toda ação grava `ops_action_log` na mesma transação do efeito: se a ação é recusada (ex.:
 * transição proibida), não fica linha nem efeito, e o operador pode tentar de novo com a mesma chave.
 * A mesma `Idempotency-Key` do mesmo ator, depois de aceita, devolve a ação já registrada sem
 * executar de novo.
 *   - `provision`: pedido de provisionamento (o job do `workers` executa);
 *   - `suspend`, `reactivate`, `archive`: transição de estado, já no estado pedido = sem nova transição;
 *   - `reprocess`, `rollback`: evento `tenancy.ops_action.requested.v1` para o `workers`, que roda o
 *     orquestrador com as migrações embutidas (`admin/actions-job.ts`).
 */
export const OPS_ACTION_EVENT = 'tenancy.ops_action.requested.v1';

export interface ListQuery {
  readonly state?: TenantState | undefined;
  readonly domain?: string | undefined;
  readonly versionBelow?: number | undefined;
  readonly cursor?: string | undefined;
  readonly limit: number;
}

export interface MigrationRunView {
  readonly run_id: string;
  readonly kind: MigrationRunKind;
  readonly status: MigrationRunStatus;
  readonly target: Readonly<Record<string, number>>;
  readonly canary_size: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly pending: number;
  readonly eta_seconds: number | null;
  readonly started_at: string;
  readonly finished_at: string | null;
}

export interface FailureView {
  readonly tenant_id: string;
  readonly domain: string;
  readonly version: number;
  readonly error_code: string;
  readonly error_detail?: string;
}

export interface OpsActionCommand {
  readonly action: 'provision' | 'reprocess' | 'rollback' | 'suspend' | 'reactivate' | 'archive';
  readonly tenantId?: string | undefined;
  readonly runId?: string | undefined;
  readonly justification: string;
  readonly idempotencyKey: string;
  readonly actor: Actor;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export interface OpsActionAccepted {
  readonly action_id: string;
  readonly status: 'accepted' | 'duplicate';
}

const encodeCursor = (id: Buffer) => id.toString('hex');
const decodeCursor = (c: string) => {
  if (!/^[0-9a-f]{32}$/.test(c)) throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: '/query/cursor', code: 'invalid_string' }] });
  return Buffer.from(c, 'hex');
};

/** `listTenantsForOps`: filtros por estado e por versão de um domínio, paginação por cursor. */
export async function listTenantsForOps(db: Kysely<TenancyDb>, q: ListQuery): Promise<{ items: TenantView[]; next_cursor: string | null }> {
  let query = db.selectFrom('tenancy_tenant as t').selectAll('t').orderBy('t.tenant_id').limit(q.limit + 1);
  if (q.state) query = query.where('t.state', '=', q.state);
  if (q.cursor) query = query.where('t.tenant_id', '>', decodeCursor(q.cursor));
  if (q.domain !== undefined && q.versionBelow !== undefined) {
    const { domain, versionBelow } = q;
    // Sem linha para o domínio = versão 0.
    query = query.where((eb) =>
      eb(
        eb.fn.coalesce(
          eb.selectFrom('tenancy_tenant_domain_version as v').select('v.version').whereRef('v.tenant_id', '=', 't.tenant_id').where('v.domain', '=', domain),
          sql.lit(0),
        ),
        '<',
        versionBelow,
      ),
    );
  }
  const rows = await query.execute();
  const page = rows.slice(0, q.limit);
  if (page.length === 0) return { items: [], next_cursor: null };
  const ids = page.map((r) => r.tenant_id);
  const versions = await db.selectFrom('tenancy_tenant_domain_version').select(['tenant_id', 'domain', 'version']).where('tenant_id', 'in', ids).orderBy('domain').execute();
  // Falhas da execução mais recente que alcançou cada tenant.
  const last = await db
    .selectFrom('tenancy_migration_tenant_result')
    .select(['tenant_id', (eb) => eb.fn.max('run_id').as('run_id')])
    .where('tenant_id', 'in', ids)
    .groupBy('tenant_id')
    .execute();
  const failed =
    last.length === 0
      ? []
      : await db
          .selectFrom('tenancy_migration_tenant_result')
          .select(['tenant_id', 'run_id'])
          .where('result', '=', 'failed')
          .where((eb) => eb.or(last.map((l) => eb.and([eb('tenant_id', '=', l.tenant_id), eb('run_id', '=', l.run_id as Buffer)]))))
          .execute();
  const items = page.map((t) => ({
    tenant_id: binToUuid(t.tenant_id),
    state: t.state,
    state_reason: t.state_reason,
    synthetic: Boolean(t.synthetic),
    domain_versions: Object.fromEntries(versions.filter((v) => v.tenant_id.equals(t.tenant_id)).map((v) => [v.domain, Number(v.version)])),
    pending_failures: failed.filter((f) => f.tenant_id.equals(t.tenant_id)).length,
    created_at: t.created_at.toISOString(),
    last_migrated_at: t.last_migrated_at ? t.last_migrated_at.toISOString() : null,
  }));
  return { items, next_cursor: rows.length > q.limit ? encodeCursor(page.at(-1)?.tenant_id as Buffer) : null };
}

const parseTarget = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as Record<string, number>;

/** `listMigrationRuns`: a em andamento e as 20 mais recentes, com estimativa de término. */
export async function listMigrationRuns(db: Kysely<TenancyDb>, environment: string, now = new Date()): Promise<MigrationRunView[]> {
  const rows = await db.selectFrom('tenancy_migration_run').selectAll().where('environment', '=', environment).orderBy('started_at', 'desc').limit(20).execute();
  return rows.map((r) => {
    const done = Number(r.succeeded) + Number(r.failed);
    const pending = Number(r.pending);
    const elapsed = (now.getTime() - r.started_at.getTime()) / 1000;
    const eta = r.status === 'running' && done > 0 ? Math.round((elapsed / done) * pending) : null;
    return {
      run_id: binToUuid(r.run_id),
      kind: r.kind,
      status: r.status,
      target: parseTarget(r.target),
      canary_size: Number(r.canary_size),
      succeeded: Number(r.succeeded),
      failed: Number(r.failed),
      pending,
      eta_seconds: eta,
      started_at: r.started_at.toISOString(),
      finished_at: r.finished_at ? r.finished_at.toISOString() : null,
    };
  });
}

/** `listMigrationFailures`: só estrutura, código e posição (data-model.md `migration_tenant_result.error_detail`). */
export async function listMigrationFailures(db: Kysely<TenancyDb>, environment: string, runId: string): Promise<FailureView[]> {
  const run = await db.selectFrom('tenancy_migration_run').select('run_id').where('run_id', '=', uuidToBin(runId)).where('environment', '=', environment).executeTakeFirst();
  if (!run) throw new AppError('tenancy.migration_run_not_found', 404, { vars: { run_id: runId } });
  const rows = await db.selectFrom('tenancy_migration_tenant_result').selectAll().where('run_id', '=', run.run_id).where('result', '=', 'failed').orderBy('tenant_id').execute();
  return rows.map((r) => ({
    tenant_id: binToUuid(r.tenant_id),
    domain: r.domain,
    version: Number(r.version),
    error_code: r.error_code ?? 'error',
    ...(r.error_detail ? { error_detail: r.error_detail } : {}),
  }));
}

const TRANSITIONS = { suspend: 'suspended', reactivate: 'active', archive: 'archived' } as const;

async function effect(trx: Transaction<TenancyDb>, cmd: OpsActionCommand, actionId: string, environment: string): Promise<void> {
  if (cmd.action === 'provision') {
    await requestProvisioningIn(trx, { tenantId: cmd.tenantId as string, idempotencyKey: `ops:${cmd.actor.id}:${cmd.idempotencyKey}`, synthetic: false, actor: cmd.actor, correlationId: cmd.correlationId });
    return;
  }
  if (cmd.action === 'reprocess' || cmd.action === 'rollback') {
    const run = await trx.selectFrom('tenancy_migration_run').select('run_id').where('run_id', '=', uuidToBin(cmd.runId as string)).where('environment', '=', environment).executeTakeFirst();
    if (!run) throw new AppError('tenancy.migration_run_not_found', 404, { vars: { run_id: cmd.runId as string } });
    const env = createEnvelope({
      event_type: OPS_ACTION_EVENT,
      data: { action_id: actionId, action: cmd.action, run_id: cmd.runId as string, operator: cmd.actor.id },
      correlation_id: cmd.correlationId,
      actor: { type: cmd.actor.type === 'service' ? 'system' : cmd.actor.type, id: cmd.actor.id },
      tenant_id: null,
    });
    await enqueue(trx, DOMAIN, TENANCY_EXCHANGE, env);
    return;
  }
  const to = TRANSITIONS[cmd.action];
  const tenantId = cmd.tenantId as string;
  if (cmd.action === 'suspend' || cmd.action === 'reactivate') {
    // Motivo `manual` da origem `tenancy` (T089): reativar pela tela não fecha fraude nem cobrança.
    const s = { tenantId, reason: 'manual' as const, source: 'tenancy', actor: cmd.actor, note: cmd.justification.trim().slice(0, 500), correlationId: cmd.correlationId };
    if (cmd.action === 'suspend') await suspendIn(trx, s);
    else await reactivateIn(trx, s);
    return;
  }
  const row = await trx.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).forUpdate().executeTakeFirst();
  if (!row) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: tenantId } });
  if (row.state === to) return;
  await transitionIn(trx, {
    tenantId,
    to,
    actor: cmd.actor,
    reason: cmd.justification.trim().slice(0, 500),
    correlationId: cmd.correlationId,
    stateReason: to === 'active' ? null : 'manual',
  });
}

/** `runOpsAction`. */
export async function runOpsAction(db: Kysely<TenancyDb>, environment: string, cmd: OpsActionCommand): Promise<OpsActionAccepted> {
  const needsTenant = cmd.action !== 'reprocess' && cmd.action !== 'rollback';
  if (needsTenant ? !cmd.tenantId : !cmd.runId) {
    throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: needsTenant ? '/body/tenant_id' : '/body/run_id', code: 'required' }] });
  }
  const previous = await findByKey(db, cmd.actor.id, cmd.idempotencyKey);
  if (previous) return { action_id: previous, status: 'duplicate' };
  try {
    return await db.transaction().execute(async (trx) => {
      const rec = await recordAction(trx, {
        actorId: cmd.actor.id,
        action: cmd.action,
        targetTenantId: cmd.tenantId,
        targetRunId: cmd.runId,
        justification: cmd.justification,
        ip: cmd.ip,
        requestId: cmd.requestId,
        correlationId: cmd.correlationId,
        idempotencyKey: cmd.idempotencyKey,
      });
      if (rec.duplicate) return { action_id: rec.actionId, status: 'duplicate' as const };
      await effect(trx, cmd, rec.actionId, environment);
      return { action_id: rec.actionId, status: 'accepted' as const };
    });
  } catch (e) {
    // Duas requisições com a mesma chave ao mesmo tempo: o índice único decide; a perdedora devolve a vencedora.
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') {
      const winner = await findByKey(db, cmd.actor.id, cmd.idempotencyKey);
      if (winner) return { action_id: winner, status: 'duplicate' };
    }
    throw e;
  }
}


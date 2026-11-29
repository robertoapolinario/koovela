import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import type { OpsActionName, TenancyDb } from './db.ts';
import { DOMAIN } from './domain.ts';
import { auditIdOf, recordAudit } from './audit.ts';
import { uuidV5 } from './uuid-v5.ts';
import { enqueueAuditRecord, type AuditRecordV1 as PlatformAuditRecord } from '@koovela/platform-audit';

/**
 * Registro das ações de operação (spec 002, T072; REQ-TEN-051; data-model.md `ops_action_log`):
 * append-only (o role `r_tenancy` só tem `INSERT`/`SELECT`), com ator, ação, alvo, justificativa,
 * IP completo, `request_id`, `correlation_id` e horário. Gravado na mesma transação da ação. A mesma
 * `Idempotency-Key` do mesmo ator devolve a linha existente, sem segunda linha nem segunda execução.
 *
 * `exportActions` entrega as linhas no formato `audit-record.v1` da spec 004 (REQ-AUD-002/007), na
 * ordem original, para a migração sem perda para a trilha central.
 */
export interface OpsActionInput {
  /** Id técnico do ator (nunca e-mail; `sub` do Cloudflare Access ou id do operador). */
  readonly actorId: string;
  readonly action: OpsActionName;
  readonly targetTenantId?: string | null | undefined;
  readonly targetRunId?: string | null | undefined;
  readonly justification: string;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly idempotencyKey?: string | null | undefined;
}

export interface RecordedAction {
  readonly actionId: string;
  /** A mesma chave já tinha sido usada pelo mesmo ator: nada novo foi gravado. */
  readonly duplicate: boolean;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const DOCUMENT = /\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;

/** Justificativa da ação: de 10 a 500 caracteres, sem e-mail nem CPF/CNPJ (sem PII). */
export function assertJustification(text: string): void {
  const t = text.trim();
  if (t.length < 10 || t.length > 500) throw new AppError('tenancy.justification_required', 422);
  if (EMAIL.test(t) || DOCUMENT.test(t)) throw new AppError('tenancy.justification_pii', 422);
}

/**
 * A ação já registrada com esta chave por este ator, se houver. Desde a spec 004 o registro é o de
 * auditoria (`audit_id` = UUIDv5 de ator + chave, no `tenancy_outbox`); as chaves usadas antes dela
 * continuam valendo pelo `tenancy_ops_action_log` (somente leitura até a fase `contract`, T064).
 */
export async function findByKey(db: Kysely<TenancyDb> | Transaction<TenancyDb>, actorId: string, key: string): Promise<string | undefined> {
  const auditId = auditIdOf('ops.tenancy.action', `${actorId}:${key}`);
  const a = await db.selectFrom('tenancy_outbox').select('event_id').where('event_id', '=', auditId).executeTakeFirst();
  if (a) return a.event_id;
  const r = await db.selectFrom('tenancy_ops_action_log').select('action_id').where('actor_id', '=', actorId).where('idempotency_key', '=', key).executeTakeFirst();
  return r ? binToUuid(r.action_id) : undefined;
}

export async function recordAction(trx: Transaction<TenancyDb>, a: OpsActionInput): Promise<RecordedAction> {
  if (a.actorId.length === 0 || a.actorId.length > 64 || a.actorId.includes('@')) throw new Error('actor_id é um id técnico de até 64 caracteres, nunca e-mail');
  assertJustification(a.justification);
  if (a.idempotencyKey) {
    const existing = await findByKey(trx, a.actorId, a.idempotencyKey);
    if (existing) return { actionId: existing, duplicate: true };
  }
  // Spec 004 (T018): a ação vai para a trilha de auditoria, no outbox, na mesma transação. Com chave,
  // o `audit_id` é determinístico e o INSERT sem IGNORE faz a corrida de duas requisições iguais dar
  // ER_DUP_ENTRY (o chamador devolve a vencedora).
  const actionId = await recordAudit(
    trx,
    {
      action: 'ops.tenancy.action',
      actor: { type: 'sre', id: a.actorId },
      tenantId: a.targetTenantId ?? null,
      target: a.targetRunId ? { type: 'migration_run', id: a.targetRunId } : a.targetTenantId ? { type: 'tenant', id: a.targetTenantId } : null,
      justification: a.justification.trim(),
      ip: a.ip.slice(0, 45),
      requestId: a.requestId,
      correlationId: a.correlationId,
      idempotencyKey: a.idempotencyKey ? `${a.actorId}:${a.idempotencyKey}` : null,
      details: { operation: a.action },
    },
    'error',
  );
  return { actionId, duplicate: false };
}

// --- exportação para a trilha da spec 004 ---------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export { uuidV5 } from './uuid-v5.ts';

export interface AuditRecordV1 {
  readonly audit_id: string;
  readonly idempotency_key: string | null;
  readonly occurred_at: string;
  readonly category: 'management';
  readonly action: string;
  readonly result: 'allowed';
  readonly actor: { readonly id: string; readonly profile: 'sre' };
  readonly tenant_id: string | null;
  readonly support_session_id: null;
  readonly target: { readonly type: string; readonly id: string } | null;
  readonly justification: string;
  readonly ip: string;
  readonly request_id: string;
  readonly correlation_id: string;
  readonly source_domain: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export function toAuditRecord(r: TenancyDb['tenancy_ops_action_log']): AuditRecordV1 {
  const actionId = binToUuid(r.action_id);
  const tenant = r.target_tenant_id ? binToUuid(r.target_tenant_id) : null;
  const run = r.target_run_id ? binToUuid(r.target_run_id) : null;
  const requestId = UUID.test(r.request_id) ? r.request_id : uuidV5(`request:${r.request_id}`);
  return {
    audit_id: actionId,
    idempotency_key: r.idempotency_key,
    occurred_at: r.occurred_at.toISOString(),
    category: 'management',
    action: `${DOMAIN}.${r.action}`,
    result: 'allowed',
    actor: { id: UUID.test(r.actor_id) ? r.actor_id : uuidV5(`actor:${r.actor_id}`), profile: 'sre' },
    tenant_id: tenant,
    support_session_id: null,
    target: run ? { type: 'migration_run', id: run } : tenant ? { type: 'tenant', id: tenant } : null,
    justification: r.justification,
    ip: r.ip,
    request_id: requestId,
    correlation_id: r.correlation_id ? binToUuid(r.correlation_id) : requestId,
    source_domain: DOMAIN,
    // O id original do ator quando não era UUID (ex.: operador do CLI), para não perder a origem.
    details: UUID.test(r.actor_id) ? {} : { actor_ref: r.actor_id },
  };
}

/** Linhas a partir de um instante, na ordem original (`occurred_at`, `action_id` UUIDv7). */
export async function exportActions(db: Kysely<TenancyDb>, since?: Date): Promise<AuditRecordV1[]> {
  let q = db.selectFrom('tenancy_ops_action_log').selectAll().orderBy('occurred_at').orderBy('action_id');
  if (since) q = q.where('occurred_at', '>=', since);
  return (await q.execute()).map(toAuditRecord);
}

/**
 * Migração dos registros provisórios para a trilha (spec 004, T019; REQ-AUD-007, SC-008): cada linha
 * do `tenancy_ops_action_log`, na ordem original, vai para o `tenancy_outbox` (canal `audit.records`)
 * com `audit_id` = `action_id`. Repetir não duplica (INSERT IGNORE no outbox, inbox no ingestor).
 */
export async function publishProvisionalAudit(db: Kysely<TenancyDb>): Promise<{ exported: number }> {
  const records = await exportActions(db);
  for (let i = 0; i < records.length; i += 200) {
    const batch = records.slice(i, i + 200);
    await db.transaction().execute(async (trx) => {
      for (const r of batch) await enqueueAuditRecord(trx, DOMAIN, r as unknown as PlatformAuditRecord);
    });
  }
  return { exported: records.length };
}

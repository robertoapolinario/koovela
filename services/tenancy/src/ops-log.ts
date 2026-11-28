import { createHash } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { OpsActionName, TenancyDb } from './db.ts';
import { DOMAIN } from './domain.ts';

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

/** A ação já registrada com esta chave por este ator, se houver. */
export async function findByKey(db: Kysely<TenancyDb> | Transaction<TenancyDb>, actorId: string, key: string): Promise<string | undefined> {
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
  const actionId = newId();
  await trx
    .insertInto('tenancy_ops_action_log')
    .values({
      action_id: uuidToBin(actionId),
      actor_id: a.actorId,
      action: a.action,
      target_tenant_id: a.targetTenantId ? uuidToBin(a.targetTenantId) : null,
      target_run_id: a.targetRunId ? uuidToBin(a.targetRunId) : null,
      justification: a.justification.trim(),
      ip: a.ip.slice(0, 45),
      request_id: a.requestId.slice(0, 64),
      correlation_id: uuidToBin(a.correlationId),
      idempotency_key: a.idempotencyKey ?? null,
      occurred_at: new Date(),
    })
    .execute();
  return { actionId, duplicate: false };
}

// --- exportação para a trilha da spec 004 ---------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUIDv5 (RFC 9562) de um nome num namespace: id estável para ator que não é UUID (ex.: `cli`). */
export function uuidV5(name: string, namespace = '6c1b6a37-6a0f-5f2e-9f4a-0d6f1b2c3a4d'): string {
  const h = createHash('sha1').update(Buffer.concat([uuidToBin(namespace), Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  h[6] = ((h[6] as number) & 0x0f) | 0x50;
  h[8] = ((h[8] as number) & 0x3f) | 0x80;
  return binToUuid(h);
}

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

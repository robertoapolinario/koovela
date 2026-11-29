import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { Kysely, Transaction } from 'kysely';
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import { createEnvelope, envelopeSchema, TENANT_AMQP_HEADER } from '@koovela/platform-outbox';
import schema from '@koovela/contracts/schemas/audit-record.schema.json' with { type: 'json' };
import { AuditRecordInvalid } from './errors.ts';
import { assertNoPersonalData } from './pii.ts';

/**
 * Gravação de registro de auditoria (spec 004, T010; REQ-AUD-001..005; research R2).
 *
 * `record(trx, domínio, entrada)` grava o registro no outbox do PRÓPRIO domínio (`<domínio>_outbox`),
 * na mesma transação da ação: se a gravação falhar, a ação é desfeita (REQ-AUD-003). O relay do
 * domínio (001) publica no exchange `audit.records`, e o `backoffice` consome a fila
 * `backoffice.audit.ingest`, deduplica por `audit_id` e anexa à trilha encadeada. Nenhum serviço lê
 * a tabela de outro (Princípio VII).
 *
 * `audit_id`: UUIDv5 da chave de idempotência com namespace por domínio e ação (a mesma ação
 * repetida não duplica, REQ-AUD-004); sem chave, UUIDv7.
 */
export const AUDIT_EXCHANGE = 'audit.records';
export const AUDIT_EVENT = 'audit.record.appended.v1';

export type AuditCategory = 'management' | 'financial' | 'support' | 'tenant_admin' | 'audit_access';
export type AuditProfile = 'owner' | 'manager' | 'receptionist' | 'professional' | 'support' | 'finance_ops' | 'growth' | 'sre' | 'consumer' | 'system' | 'none';

/** Registro no formato `audit-record.v1` (packages/contracts/schemas/audit-record.schema.json). */
export interface AuditRecordV1 {
  audit_id: string;
  idempotency_key?: string | null;
  occurred_at: string;
  category: AuditCategory;
  action: string;
  result: 'allowed' | 'denied';
  actor: { id: string; profile: AuditProfile };
  tenant_id?: string | null;
  support_session_id?: string | null;
  target?: { type?: string; id?: string } | null;
  justification?: string | null;
  ip?: string | null;
  request_id: string;
  correlation_id: string;
  source_domain: string;
  details?: Record<string, unknown>;
}

export interface AuditEntry {
  readonly category: AuditCategory;
  readonly action: string;
  readonly result: 'allowed' | 'denied';
  readonly actor: { readonly id: string; readonly profile: AuditProfile };
  readonly tenantId?: string | null | undefined;
  readonly supportSessionId?: string | null | undefined;
  readonly target?: { readonly type: string; readonly id: string } | null | undefined;
  readonly justification?: string | null | undefined;
  readonly ip?: string | null | undefined;
  readonly requestId: string;
  readonly correlationId: string;
  readonly idempotencyKey?: string | null | undefined;
  readonly details?: Record<string, unknown> | undefined;
  readonly occurredAt?: Date | undefined;
}

export { AuditRecordInvalid } from './errors.ts';

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
const validateSchema = ajv.compile<AuditRecordV1>(schema);

/** Namespace dos UUIDv5 de auditoria (fixo; mudar quebraria a deduplicação). */
export const AUDIT_NAMESPACE = '6c9a3f7e-3d2b-5b8c-9a51-0e4d2f6b7a10';

export function auditIdFor(domain: string, action: string, idempotencyKey?: string | null): string {
  if (!idempotencyKey) return uuidv7();
  return uuidv5(idempotencyKey, uuidv5(`${domain}:${action}`, AUDIT_NAMESPACE));
}

/** Valida e devolve o registro `audit-record.v1`. Recusa dado pessoal e conteúdo de negócio (REQ-AUD-014). */
export function validateAuditRecord(record: AuditRecordV1): AuditRecordV1 {
  if (!validateSchema(record)) {
    throw new AuditRecordInvalid((validateSchema.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`.trim()));
  }
  assertNoPersonalData(record);
  return record;
}

export function toAuditRecord(domain: string, e: AuditEntry): AuditRecordV1 {
  const record: AuditRecordV1 = {
    audit_id: auditIdFor(domain, e.action, e.idempotencyKey),
    ...(e.idempotencyKey ? { idempotency_key: e.idempotencyKey } : {}),
    occurred_at: (e.occurredAt ?? new Date()).toISOString(),
    category: e.category,
    action: e.action,
    result: e.result,
    actor: { id: e.actor.id, profile: e.actor.profile },
    tenant_id: e.tenantId ?? null,
    support_session_id: e.supportSessionId ?? null,
    target: e.target ? { type: e.target.type, id: e.target.id } : null,
    justification: e.justification ?? null,
    ip: e.ip ?? null,
    request_id: e.requestId,
    correlation_id: e.correlationId,
    source_domain: domain,
    ...(e.details ? { details: e.details } : {}),
  };
  return validateAuditRecord(record);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTrx = Transaction<any> | Kysely<any>;

/**
 * Grava um registro já pronto no outbox do domínio, de forma idempotente (`INSERT IGNORE` pelo
 * `event_id` = `audit_id`): a mesma ação reprocessada não falha nem duplica (REQ-AUD-004).
 */
export async function enqueueAuditRecord(trx: AnyTrx, domain: string, record: AuditRecordV1, options: RecordOptions = {}): Promise<string> {
  validateAuditRecord(record);
  const base = createEnvelope({
    event_type: AUDIT_EVENT,
    data: { source_domain: record.source_domain, record } as unknown as Record<string, unknown>,
    correlation_id: record.correlation_id,
    actor: record.actor.profile === 'system' ? { type: 'system', id: record.actor.id } : { type: 'user', id: record.actor.id },
    tenant_id: record.tenant_id ?? null,
    occurred_at: new Date(record.occurred_at),
  });
  const env = envelopeSchema.parse({ ...base, event_id: record.audit_id });
  const headers = env.tenant_id ? { [TENANT_AMQP_HEADER]: env.tenant_id } : {};
  const insert = trx.insertInto(`${domain}_outbox`);
  await (options.onDuplicate === 'error' ? insert : insert.ignore())
    .values({ event_id: env.event_id, event_type: env.event_type, exchange: AUDIT_EXCHANGE, payload: JSON.stringify(env), headers: JSON.stringify(headers) })
    .execute();
  return record.audit_id;
}

export interface RecordOptions {
  /**
   * Mesma chave de idempotência já gravada: `ignore` (padrão) não falha nem duplica (REQ-AUD-004);
   * `error` deixa o `ER_DUP_ENTRY` subir, para o domínio usar o registro como trava de idempotência
   * da própria ação (duas requisições iguais ao mesmo tempo: só uma executa).
   */
  readonly onDuplicate?: 'ignore' | 'error';
}

/** Registro de auditoria na transação da ação (T010). Devolve o `audit_id`. */
export async function record(trx: AnyTrx, domain: string, entry: AuditEntry, options: RecordOptions = {}): Promise<string> {
  return enqueueAuditRecord(trx, domain, toAuditRecord(domain, entry), options);
}

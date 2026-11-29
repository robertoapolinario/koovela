import type { Kysely, Transaction } from 'kysely';
import { auditIdFor, record, type AuditEntry } from '@koovela/platform-audit';
import type { TenancyDb } from './db.ts';
import { DOMAIN } from './domain.ts';
import type { Actor } from './lifecycle/state-machine.ts';
import { uuidV5 } from './uuid-v5.ts';

/**
 * Trilha de auditoria do `tenancy` (spec 004, T018/T067; REQ-AUD-001..004): o registro entra no
 * `tenancy_outbox`, na transação da ação, e segue para a trilha central pelo relay. Os atores do
 * `tenancy` são ids técnicos (`sub` do Access, operador do CLI, serviço chamador): viram UUIDv5
 * estáveis, como na exportação dos registros provisórios.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const actorUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`actor:${id}`));
export const requestUuid = (id: string): string => (UUID.test(id) ? id : uuidV5(`request:${id}`));

export interface TenancyAuditInput {
  readonly action: 'ops.tenancy.action' | 'internal.tenancy.provision' | 'internal.tenancy.transition';
  readonly actor: Actor;
  readonly tenantId?: string | null | undefined;
  readonly target?: { readonly type: string; readonly id: string } | null | undefined;
  readonly justification?: string | null | undefined;
  readonly ip?: string | null | undefined;
  readonly requestId: string;
  readonly correlationId: string;
  /** Chave de idempotência da ação (já com o ator, quando a unicidade é por ator). */
  readonly idempotencyKey?: string | null | undefined;
  readonly details?: Record<string, unknown> | undefined;
}

export function auditIdOf(action: TenancyAuditInput['action'], idempotencyKey: string): string {
  return auditIdFor(DOMAIN, action, idempotencyKey);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function recordAudit(trx: Transaction<TenancyDb> | Kysely<any>, a: TenancyAuditInput, onDuplicate: 'ignore' | 'error' = 'ignore'): Promise<string> {
  const entry: AuditEntry = {
    category: 'management',
    action: a.action,
    result: 'allowed',
    actor: { id: actorUuid(a.actor.id), profile: a.actor.type === 'sre' ? 'sre' : 'system' },
    tenantId: a.tenantId ?? null,
    target: a.target ?? null,
    justification: a.justification ?? null,
    ip: a.ip ?? null,
    requestId: requestUuid(a.requestId),
    correlationId: a.correlationId,
    idempotencyKey: a.idempotencyKey ?? null,
    details: a.details,
  };
  return record(trx as never, DOMAIN, entry, { onDuplicate });
}

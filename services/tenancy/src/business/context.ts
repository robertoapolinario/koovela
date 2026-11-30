import type { Kysely, Transaction } from 'kysely';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import type { TenantSchemaDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { TENANCY_EXCHANGE } from '../lifecycle/state-machine.ts';

/**
 * Quem pede a ação (spec 005): ator e tenant decididos no gateway (credencial + `x-koovela-*`), nunca
 * pelo corpo. `branchScope = null` é a rede inteira; uma lista limita o Gerente e a Recepção às filiais
 * dela (REQ-NEG-070). Recurso fora do alcance responde 404 (REQ-IDN-056).
 */
export interface Caller {
  readonly accountId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly branchScope: readonly string[] | null;
  readonly supportSessionId?: string | null | undefined;
  readonly ip: string;
  readonly device?: string | undefined;
  readonly requestId: string;
  readonly correlationId: string;
}

export type TenantTrx = Transaction<TenantSchemaDb> | Kysely<TenantSchemaDb>;

export const isOwner = (c: Caller) => c.roles.includes('owner') || (c.supportSessionId != null && (c.roles.includes('support') || c.roles.includes('sre')));
export const reachesBranch = (c: Caller, branchId: string) => c.branchScope === null || c.branchScope.includes(branchId);
export const notFound = () => new AppError('platform.not_found', 404);
export const forbidden = () => new AppError('authz.forbidden', 403);

const PROFILES: readonly AuditProfile[] = ['owner', 'manager', 'receptionist', 'professional', 'support', 'sre'];
export const profileOf = (c: Caller): AuditProfile => (PROFILES.find((p) => c.roles.includes(p)) ?? 'none') as AuditProfile;

/** Evento do domínio no outbox do schema do tenant, na transação da mudança (research R14). */
export async function publishEvent(trx: TenantTrx, eventType: string, data: Record<string, unknown>, c: Pick<Caller, 'tenantId' | 'correlationId'> & { readonly accountId?: string | undefined }): Promise<void> {
  const env = createEnvelope({ event_type: eventType, data, correlation_id: c.correlationId, actor: c.accountId ? { type: 'user', id: c.accountId } : { type: 'system', id: DOMAIN }, tenant_id: c.tenantId });
  await enqueue(trx as never, DOMAIN, TENANCY_EXCHANGE, env);
}

/** Registro na trilha (spec 004) na mesma transação, com a categoria da matriz (REQ-NEG-071). */
export async function audit(trx: TenantTrx, c: Caller, e: { readonly action: string; readonly target: { readonly type: string; readonly id: string }; readonly justification?: string | null; readonly details?: Record<string, unknown> }): Promise<void> {
  const category = matrix.actions[e.action]?.audit_category;
  if (!category) throw new Error(`ação ${e.action} sem audit_category na matriz`);
  await record(trx as never, DOMAIN, {
    category,
    action: e.action,
    result: 'allowed',
    actor: { id: c.accountId, profile: profileOf(c) },
    tenantId: c.tenantId,
    supportSessionId: c.supportSessionId ?? null,
    target: e.target,
    justification: e.justification ?? null,
    ip: c.ip,
    requestId: c.requestId,
    correlationId: c.correlationId,
    ...(e.details ? { details: e.details } : {}),
  });
}

export const nowId = () => newId();

import type { Kysely, Transaction } from 'kysely';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue } from '@koovela/platform-outbox';
import type { CatalogGlobalDb, CatalogTenantDb } from './db.ts';
import { CATALOG_EXCHANGE, DOMAIN } from './domain.ts';
import type { CatalogEventType } from './events.ts';
import { actorUuid, requestUuid } from './events.ts';

/**
 * Contexto do chamador do catálogo (gateway → headers confiáveis `x-koovela-*`):
 * `branchScope = null` = rede inteira (Proprietário / suporte); lista = filiais do Gerente/Recepção/Colaborador.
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

export type TenantTrx = Transaction<CatalogTenantDb> | Kysely<CatalogTenantDb>;
export type GlobalTrx = Transaction<CatalogGlobalDb> | Kysely<CatalogGlobalDb>;

export const isOwner = (c: Caller): boolean =>
  c.roles.includes('owner') || (c.supportSessionId != null && (c.roles.includes('support') || c.roles.includes('sre')));
export const isManager = (c: Caller): boolean => c.roles.includes('manager') && !isOwner(c);
export const reachesBranch = (c: Caller, branchId: string): boolean => c.branchScope === null || c.branchScope.includes(branchId);
export const notFound = (): AppError => new AppError('platform.not_found', 404);
export const forbidden = (): AppError => new AppError('authz.forbidden', 403);

const PROFILES: readonly AuditProfile[] = ['owner', 'manager', 'receptionist', 'professional', 'support', 'growth', 'sre'];
export const profileOf = (c: Caller): AuditProfile => (PROFILES.find((p) => c.roles.includes(p)) ?? 'none') as AuditProfile;

export async function publishEvent(
  trx: TenantTrx,
  eventType: CatalogEventType,
  data: Record<string, unknown>,
  c: Pick<Caller, 'tenantId' | 'correlationId'> & { readonly accountId?: string | undefined },
): Promise<string> {
  const env = createEnvelope({
    event_type: eventType,
    data,
    correlation_id: c.correlationId,
    actor: c.accountId ? { type: 'user', id: c.accountId } : { type: 'system', id: DOMAIN },
    tenant_id: c.tenantId,
  });
  await enqueue(trx as never, DOMAIN, CATALOG_EXCHANGE, env);
  return env.event_id;
}

export async function auditAction(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any> | Kysely<any>,
  c: Caller,
  e: {
    readonly action: string;
    readonly target: { readonly type: string; readonly id: string };
    readonly justification?: string | null;
    readonly tenantId?: string | null;
    readonly details?: Record<string, unknown>;
  },
): Promise<void> {
  const category = matrix.actions[e.action]?.audit_category;
  if (!category) throw new Error(`ação ${e.action} sem audit_category na matriz`);
  await record(trx as never, DOMAIN, {
    category,
    action: e.action,
    result: 'allowed',
    actor: { id: actorUuid(c.accountId), profile: profileOf(c) },
    tenantId: e.tenantId === undefined ? c.tenantId : e.tenantId,
    supportSessionId: c.supportSessionId ?? null,
    target: e.target,
    justification: e.justification ?? null,
    ip: c.ip,
    requestId: requestUuid(c.requestId),
    correlationId: c.correlationId,
    ...(e.details ? { details: e.details } : {}),
  });
}

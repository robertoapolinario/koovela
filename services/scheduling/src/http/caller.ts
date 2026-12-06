import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedBranchScope, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { Caller } from '../context.ts';
import { forbidden } from '../context.ts';

export function tenantCaller(req: FastifyRequest, gatewayToken: string | undefined): Caller {
  const actor = trustedActor(req.headers, gatewayToken);
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!actor || !tenantId || !actor.tenant_id || actor.tenant_id !== tenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  const branchScope = trustedBranchScope(req.headers, gatewayToken);
  const ctx = currentContext();
  return {
    accountId: actor.subject_id,
    personId: actor.subject_id,
    tenantId,
    roles,
    branchScope,
    supportSessionId: actor.support_session_id,
    ip: String(req.headers['x-koovela-client-ip'] ?? req.ip),
    requestId: req.id,
    correlationId: ctx?.correlation_id ?? req.id,
  };
}

export function publicTenant(req: FastifyRequest, gatewayToken: string | undefined): string {
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!tenantId) throw new AppError('platform.not_found', 404);
  return tenantId;
}

export function assertRoles(c: Caller, allowed: readonly string[]): void {
  if (!allowed.some((r) => c.roles.includes(r))) throw forbidden();
}

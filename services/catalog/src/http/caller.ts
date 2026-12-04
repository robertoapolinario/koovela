import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { trustedActor, trustedBranchScope, trustedRoles, trustedTenant, type ActorContext } from '@koovela/platform-tenancy';
import type { Caller } from '../context.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function clientIp(req: FastifyRequest): string {
  const h = req.headers['x-koovela-client-ip'];
  return typeof h === 'string' && /^[0-9a-f.:]{3,45}$/i.test(h) ? h : req.ip;
}

export function trace(req: FastifyRequest) {
  const requestId = UUID.test(req.id) ? req.id : newId();
  const corr = req.headers[CORRELATION_HEADER];
  return { requestId, correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId };
}

export function actorOf(req: FastifyRequest, gatewayToken: string | undefined, kinds: readonly string[]): ActorContext {
  const a = trustedActor(req.headers, gatewayToken);
  if (!a || !kinds.includes(a.kind)) throw new AppError('platform.unauthorized', 401);
  return a;
}

export function tenantCaller(req: FastifyRequest, gatewayToken: string | undefined): Caller {
  const a = actorOf(req, gatewayToken, ['staff', 'support']);
  const tenantId = trustedTenant(req.headers, gatewayToken) ?? a.tenant_id;
  if (!tenantId) throw new AppError('platform.not_found', 404);
  const ua = req.headers['user-agent'];
  return {
    accountId: a.subject_id,
    tenantId,
    roles: trustedRoles(req.headers, gatewayToken),
    branchScope: trustedBranchScope(req.headers, gatewayToken),
    supportSessionId: a.kind === 'support' ? a.subject_id : null,
    ip: clientIp(req),
    device: typeof ua === 'string' ? ua.slice(0, 300) : undefined,
    ...trace(req),
  };
}

export function adminCaller(req: FastifyRequest, gatewayToken: string | undefined): Caller {
  const a = actorOf(req, gatewayToken, ['platform_admin']);
  const roles = trustedRoles(req.headers, gatewayToken);
  if (!roles.includes('sre') && !roles.includes('growth')) throw new AppError('authz.forbidden', 403);
  return {
    accountId: a.subject_id,
    tenantId: '',
    roles,
    branchScope: null,
    supportSessionId: null,
    ip: clientIp(req),
    ...trace(req),
  };
}

export function publicTenant(req: FastifyRequest, gatewayToken: string | undefined): string {
  const t = trustedTenant(req.headers, gatewayToken);
  if (!t) throw new AppError('platform.not_found', 404);
  return t;
}

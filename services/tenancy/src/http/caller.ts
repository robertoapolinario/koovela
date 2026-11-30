import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { trustedActor, trustedBranchScope, trustedRoles, trustedTenant, type ActorContext } from '@koovela/platform-tenancy';
import type { Caller } from '../business/context.ts';

/**
 * Quem chama as rotas do `tenancy` da spec 005: ator, papéis, filiais do escopo e tenant vêm só do
 * gateway (credencial do gateway nos cabeçalhos `x-koovela-*`); nada disso é lido do corpo.
 */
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

/** Equipe ou suporte dentro de um tenant (rotas `/v1/tenant/*`). */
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

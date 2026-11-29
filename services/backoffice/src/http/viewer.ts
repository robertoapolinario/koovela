import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { Viewer, ViewerProfile } from '../audit/search.ts';

/**
 * Quem está pedindo (spec 004): o ator, os papéis e o tenant vêm só do gateway, junto com a credencial
 * dele (o gateway descarta o que o cliente manda nesses cabeçalhos). IP do cliente e ids da requisição
 * vão para os registros de auditoria.
 */
const PROFILES: readonly ViewerProfile[] = ['sre', 'finance_ops', 'support', 'growth'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function meta(req: FastifyRequest) {
  const requestId = UUID.test(req.id) ? req.id : newId();
  const corr = req.headers[CORRELATION_HEADER];
  const ip = req.headers['x-koovela-client-ip'];
  return { requestId, correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId, ip: typeof ip === 'string' ? ip.slice(0, 45) : req.ip };
}

export function adminViewer(req: FastifyRequest, gatewayToken: string | undefined): Viewer {
  const a = trustedActor(req.headers, gatewayToken);
  if (!a || a.kind !== 'platform_admin') throw new AppError('identity.token_invalid', 401);
  const roles = trustedRoles(req.headers, gatewayToken);
  const profile = PROFILES.find((p) => roles.includes(p));
  if (!profile) throw new AppError('authz.forbidden', 403);
  return { accountId: a.subject_id, profile, ...meta(req) };
}

export function ownerViewer(req: FastifyRequest, gatewayToken: string | undefined): Viewer {
  const a = trustedActor(req.headers, gatewayToken);
  if (!a || a.kind !== 'staff') throw new AppError('identity.token_invalid', 401);
  const tenantId = trustedTenant(req.headers, gatewayToken) ?? a.tenant_id;
  if (!tenantId || !trustedRoles(req.headers, gatewayToken).includes('owner')) throw new AppError('authz.forbidden', 403);
  return { accountId: a.subject_id, profile: 'owner', tenantId, ...meta(req) };
}

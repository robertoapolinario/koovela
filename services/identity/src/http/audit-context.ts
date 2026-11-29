import type { FastifyRequest } from 'fastify';
import type { AuditProfile } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import type { ActorContext } from '@koovela/platform-tenancy';
import { SYSTEM_ACTOR, type IdentityAudit } from '../audit.ts';

/**
 * Contexto de auditoria de uma requisição (spec 004, T067): ator, IP do cliente (repassado pelo
 * gateway em `x-koovela-client-ip`), `request_id` e `correlation_id`. O domínio grava o registro na
 * transação da ação com esse contexto.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function clientIp(req: FastifyRequest): string {
  const h = req.headers['x-koovela-client-ip'];
  return typeof h === 'string' && /^[0-9a-f.:]{3,45}$/i.test(h) ? h : req.ip;
}

export function auditOf(req: FastifyRequest, actor: ActorContext | null, profile: AuditProfile, extra: { readonly justification?: string | undefined } = {}): IdentityAudit {
  const requestId = UUID.test(req.id) ? req.id : newId();
  const corr = req.headers[CORRELATION_HEADER];
  return {
    actorId: actor?.subject_id ?? SYSTEM_ACTOR,
    profile: actor ? profile : 'system',
    ip: clientIp(req),
    requestId,
    correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId,
    tenantId: actor?.tenant_id ?? null,
    supportSessionId: actor?.support_session_id ?? null,
    ...(extra.justification ? { justification: extra.justification } : {}),
  };
}

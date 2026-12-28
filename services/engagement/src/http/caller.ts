import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { trustedActor, trustedBranchScope, trustedGrants, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { AdminCaller } from '../reviews/moderation/audit.ts';

/** Consumidor da credencial resolvida no gateway (REQ-IDN-041); nenhum cabeçalho do cliente é aceito. */
export function consumerCaller(req: FastifyRequest, gatewayToken: string | undefined): string {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  if (actor.kind !== 'consumer') throw new AppError('authz.forbidden', 403);
  return actor.subject_id;
}

/** Pessoa da equipe (ou suporte em sessão aberta), com o alcance que o gateway resolveu. */
export interface TeamCaller {
  readonly accountId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  /** `null`: a rede inteira. */
  readonly branchScope: readonly string[] | null;
  readonly actorKind?: 'staff' | 'support' | 'platform_admin' | undefined;
  readonly grants?: readonly string[] | undefined;
  readonly authTime?: number | undefined;
  /** Id na equipe (007) de quem tem o papel Colaborador; `null`: não atende aqui. Nunca é o id da conta. */
  readonly professionalId?: string | null | undefined;
}

export function teamCaller(req: FastifyRequest, gatewayToken: string | undefined): TeamCaller {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  const tenantId = trustedTenant(req.headers, gatewayToken) ?? actor.tenant_id;
  if (!['staff', 'support'].includes(actor.kind) || !tenantId) throw new AppError('authz.forbidden', 403);
  return {
    accountId: actor.subject_id,
    tenantId,
    roles: trustedRoles(req.headers, gatewayToken),
    branchScope: trustedBranchScope(req.headers, gatewayToken),
    actorKind: actor.kind === 'support' ? 'support' : 'staff',
    grants: trustedGrants(req.headers, gatewayToken),
    authTime: actor.auth_time,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pessoa da Gestão com o perfil Suporte, com o que a trilha de auditoria precisa. */
export function adminCaller(req: FastifyRequest, gatewayToken: string | undefined): AdminCaller {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  if (actor.kind !== 'platform_admin' || !trustedRoles(req.headers, gatewayToken).includes('support')) throw new AppError('authz.forbidden', 403);
  const ip = req.headers['x-koovela-client-ip'];
  const requestId = UUID.test(req.id) ? req.id : newId();
  const correlation = req.headers[CORRELATION_HEADER];
  return {
    accountId: actor.subject_id,
    ip: typeof ip === 'string' && isIP(ip) ? ip : req.ip,
    requestId,
    correlationId: typeof correlation === 'string' && UUID.test(correlation) ? correlation : requestId,
  };
}

/** Tenant do slug, resolvido no gateway; sem ele a página não existe. */
export function publicTenant(req: FastifyRequest, gatewayToken: string | undefined): string {
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!tenantId) throw new AppError('platform.not_found', 404);
  return tenantId;
}

/** Outro serviço, com a credencial deste domínio. Sem credencial configurada, recusa todos. */
export function requireService(req: FastifyRequest, serviceToken: string | undefined): void {
  const got = Buffer.from(req.headers.authorization ?? '');
  const want = Buffer.from(`Bearer ${serviceToken ?? ''}`);
  if (!serviceToken || got.length !== want.length || !timingSafeEqual(got, want)) throw new AppError('platform.unauthorized', 401);
}

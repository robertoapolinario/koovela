import { timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedBranchScope, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';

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
}

export function teamCaller(req: FastifyRequest, gatewayToken: string | undefined): TeamCaller {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  const tenantId = trustedTenant(req.headers, gatewayToken) ?? actor.tenant_id;
  if (!['staff', 'support'].includes(actor.kind) || !tenantId) throw new AppError('authz.forbidden', 403);
  return { accountId: actor.subject_id, tenantId, roles: trustedRoles(req.headers, gatewayToken), branchScope: trustedBranchScope(req.headers, gatewayToken) };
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

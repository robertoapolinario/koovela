import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';

/** Consumidor da credencial resolvida no gateway (REQ-IDN-041); nenhum cabeçalho do cliente é aceito. */
export function consumerCaller(req: FastifyRequest, gatewayToken: string | undefined): string {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  if (actor.kind !== 'consumer') throw new AppError('authz.forbidden', 403);
  return actor.subject_id;
}

export interface StaffCaller {
  readonly subjectId: string;
  readonly tenantId: string | null;
  readonly roles: readonly string[];
}

/** Exige ator autenticado e pelo menos um dos papéis permitidos vindos do gateway. */
export function roleCaller(
  req: FastifyRequest,
  gatewayToken: string | undefined,
  allowedRoles: readonly string[],
  opts: { readonly requireTenant?: boolean } = {},
): StaffCaller {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  const roles = trustedRoles(req.headers, gatewayToken);
  if (!roles.some((r) => allowedRoles.includes(r))) throw new AppError('authz.forbidden', 403);
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (opts.requireTenant && !tenantId) throw new AppError('platform.tenant_required', 400);
  return { subjectId: actor.subject_id, tenantId: tenantId ?? null, roles };
}

import type { FastifyRequest } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';

/** Consumidor da credencial resolvida no gateway (REQ-IDN-041); nenhum cabeçalho do cliente é aceito. */
export function consumerCaller(req: FastifyRequest, gatewayToken: string | undefined): string {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) throw new AppError('platform.unauthorized', 401);
  if (actor.kind !== 'consumer') throw new AppError('authz.forbidden', 403);
  return actor.subject_id;
}

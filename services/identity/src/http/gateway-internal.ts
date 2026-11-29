import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';
import type { AuthzContextView } from '../authz/context.ts';
import type { PrivilegedEntry } from '../authz/privileged.ts';
import { parseWith, problemHandler } from './problem.ts';

/**
 * Rotas internas para o gateway (spec 003, T043/T045), só com a credencial do gateway e o ator que
 * ele resolveu: o contexto de autorização do ator e o registro de ação privilegiada.
 */
export interface GatewayInternalService {
  context(actor: NonNullable<ReturnType<typeof trustedActor>>): Promise<AuthzContextView>;
  record(actor: NonNullable<ReturnType<typeof trustedActor>>, entry: PrivilegedEntry): Promise<string>;
}

const entryBody = z.strictObject({
  action: z.string().regex(/^[a-z_]+(\.[a-z_0-9]+)+$/).max(96),
  result: z.enum(['allowed', 'denied']),
  ip: z.string().min(2).max(45),
  request_id: z.string().min(1).max(64),
  profile: z.string().min(1).max(32),
  target_type: z.string().max(32).optional(),
  target_id: z.string().max(64).optional(),
  justification: z.string().max(500).optional(),
});

export async function gatewayInternalRoutes(app: FastifyInstance, opts: { readonly service: GatewayInternalService; readonly gatewayToken: () => string | undefined }): Promise<void> {
  problemHandler(app);
  const actorOf = (headers: Record<string, unknown>) => {
    const a = trustedActor(headers, opts.gatewayToken());
    if (!a) throw new AppError('platform.unauthorized', 401);
    return a;
  };
  app.get('/v1/internal/identity/authz-context', async (req) => opts.service.context(actorOf(req.headers)));
  app.post('/v1/internal/identity/privileged-actions', async (req, reply) => {
    const actor = actorOf(req.headers);
    const id = await opts.service.record(actor, parseWith(entryBody, req.body, '/body'));
    return reply.status(201).send({ action_id: id });
  });
}

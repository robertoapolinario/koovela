import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, type ActorContext } from '@koovela/platform-tenancy';
import type { ConsumerProfileView, ProfilePatch } from '../consumer/stage2.ts';
import { parseWith, problemHandler } from './problem.ts';

/**
 * Perfil do consumidor (spec 003, T036; REQ-IDN-071): `GET`/`PATCH /v1/consumer/me` com CPF e
 * telefone mascarados, e `POST /v1/auth/email/confirm` (link de uso único). O consumidor vem do
 * ator resolvido no gateway, aceito só com a credencial de serviço do gateway.
 */
export interface ConsumerService {
  get(consumerId: string): Promise<ConsumerProfileView>;
  update(consumerId: string, patch: ProfilePatch): Promise<ConsumerProfileView>;
  confirmEmail(token: string): Promise<{ kind: 'consumer' | 'staff'; profile_stage?: 1 | 2 }>;
}

export interface ConsumerRoutesOptions {
  readonly service: ConsumerService;
  readonly gatewayToken: () => string | undefined;
}

const patchBody = z.strictObject({
  name: z.string().max(120).optional(),
  email: z.string().max(254).optional(),
  cpf: z.string().regex(/^[0-9]{11}$/).optional(),
  birth_date: z.iso.date().optional(),
});
const confirmBody = z.strictObject({ token: z.string().min(20).max(128) });

export function requireConsumer(req: FastifyRequest, gatewayToken: string | undefined): ActorContext {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor || actor.kind !== 'consumer') throw new AppError('identity.token_invalid', 401);
  return actor;
}

export async function consumerRoutes(app: FastifyInstance, opts: ConsumerRoutesOptions): Promise<void> {
  problemHandler(app);
  app.get('/v1/consumer/me', async (req, reply) => {
    const actor = requireConsumer(req, opts.gatewayToken());
    void reply.header('cache-control', 'no-store');
    return opts.service.get(actor.subject_id);
  });
  app.patch('/v1/consumer/me', async (req, reply) => {
    const actor = requireConsumer(req, opts.gatewayToken());
    const b = parseWith(patchBody, req.body, '/body');
    void reply.header('cache-control', 'no-store');
    return opts.service.update(actor.subject_id, b);
  });
  app.post('/v1/auth/email/confirm', async (req, reply) => {
    const b = parseWith(confirmBody, req.body, '/body');
    void reply.header('cache-control', 'no-store');
    return opts.service.confirmEmail(b.token);
  });
}

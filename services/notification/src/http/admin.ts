import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const UpdateTemplateSchema = z.object({
  code: z.string().min(1),
  channel: z.enum(['push', 'sms', 'email', 'whatsapp', 'inbox']),
  locale: z.literal('pt-BR'),
  subject: z.string().optional(),
  body: z.string().min(1),
  variables: z.array(z.string()).default([]),
});

const UpdatePolicySchema = z.object({
  order: z.array(z.enum(['push', 'sms', 'email', 'whatsapp'])).min(1),
});

export function registerAdminRoutes(app: FastifyInstance): void {
  let policyVersion = 1;

  app.put('/v1/admin/notification/templates', async (request, reply) => {
    const parsed = UpdateTemplateSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_template' });
    return reply.code(200).send({ updated: true, version: 2, template: parsed.data });
  });

  app.put('/v1/admin/notification/policy', async (request, reply) => {
    const parsed = UpdatePolicySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_policy' });
    policyVersion += 1;
    return reply.code(200).send({ updated: true, version: policyVersion, order: parsed.data.order });
  });
}

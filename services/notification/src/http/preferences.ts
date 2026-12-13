import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PreferencesStore } from '../preferences/preferences.js';
import { verifyUnsubscribeToken } from '../preferences/unsubscribe.js';

const SetPreferencesSchema = z.object({
  group: z.enum(['essential', 'operational', 'engagement', 'marketing', 'promotional']),
  channels: z.array(z.enum(['push', 'sms', 'email', 'whatsapp', 'inbox'])),
});

export function registerPreferencesRoutes(app: FastifyInstance, store: PreferencesStore, secret: string): void {
  app.get('/v1/consumer/preferences', async (request, reply) => {
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    return reply.code(200).send({
      essential: store.get(consumerId, 'essential'),
      engagement: store.get(consumerId, 'engagement'),
    });
  });

  app.put('/v1/consumer/preferences', async (request, reply) => {
    const parsed = SetPreferencesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_preferences' });
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    const res = store.set(consumerId, parsed.data.group, parsed.data.channels);
    if (!res.ok) return reply.code(400).send({ error: res.error });
    return reply.code(200).send({ updated: true });
  });

  app.post<{ Querystring: { token: string } }>('/v1/unsubscribe', async (request, reply) => {
    const verified = verifyUnsubscribeToken(request.query.token, secret);
    if (!verified) return reply.code(400).send({ error: 'invalid_unsubscribe_token' });
    return reply.code(200).send({ unsubscribed: true, group: verified.group });
  });
}

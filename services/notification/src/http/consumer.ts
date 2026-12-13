import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

const RegisterDeviceSchema = z.object({
  channel: z.enum(['push', 'webpush']),
  tokenOrEndpoint: z.string().min(1),
});

export function registerConsumerRoutes(app: FastifyInstance): void {
  const devices = new Map<string, Array<{ channel: string; tokenOrEndpoint: string }>>();
  const inbox = new Map<string, Array<{ id: string; title: string; body: string; readAt: string | null }>>();

  app.post('/v1/consumer/devices', async (request, reply) => {
    const parsed = RegisterDeviceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_device_payload' });
    }
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    const list = devices.get(consumerId) ?? [];
    list.push(parsed.data);
    devices.set(consumerId, list);
    return reply.code(201).send({ registered: true });
  });

  app.get('/v1/consumer/inbox', async (request, reply) => {
    const consumerId = String(request.headers['x-consumer-id'] ?? 'anonymous');
    return reply.code(200).send({ items: inbox.get(consumerId) ?? [] });
  });
}

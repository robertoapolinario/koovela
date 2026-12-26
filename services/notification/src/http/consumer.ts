import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DeviceStore } from '../devices/devices.ts';
import type { InboxStore } from '../inbox/inbox.ts';
import { parseWith } from './problem.ts';

/** Tamanho da coluna `token_or_endpoint`. */
const MAX_ADDRESS = 512;

const DeviceSchema = z.strictObject({
  channel: z.enum(['push', 'browser']),
  token: z.string().min(1).max(2048),
});
const PushTokenSchema = z.string().max(MAX_ADDRESS);
/** Inscrição do Web Push como o navegador a serializa (`PushSubscription.toJSON()`). */
const SubscriptionSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(MAX_ADDRESS),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
const InboxQuerySchema = z.object({ cursor: z.uuid().optional() });

export interface ConsumerRoutesDeps {
  readonly devices: DeviceStore;
  readonly inbox: InboxStore;
  readonly caller: (req: FastifyRequest) => string;
}

export function registerConsumerRoutes(app: FastifyInstance, deps: ConsumerRoutesDeps): void {
  app.post('/v1/consumer/devices', async (req, reply) => {
    const consumerId = deps.caller(req);
    const { channel, token } = parseWith(DeviceSchema, req.body, '/body');
    if (channel === 'push') {
      await deps.devices.register(consumerId, { channel, address: parseWith(PushTokenSchema, token, '/body/token') });
    } else {
      const sub = parseWith(SubscriptionSchema, parseJson(token), '/body/token');
      await deps.devices.register(consumerId, { channel, address: sub.endpoint, keys: sub.keys });
    }
    return reply.code(201).send({ registered: true });
  });

  app.get('/v1/consumer/inbox', async (req) => {
    const consumerId = deps.caller(req);
    const { cursor } = parseWith(InboxQuerySchema, req.query, '/query');
    return deps.inbox.list(consumerId, { cursor });
  });
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

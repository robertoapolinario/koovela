import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { seedOffers } from '../__tests__/offers-seed.ts';
import { GW_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { registerOfferRoutes } from '../http/offers.ts';
import { problemHandler } from '../http/problem.ts';

/** T042 (spec 014, REQ-FIL-060): a oferta só existe para quem a recebeu, mesmo para quem está na fila de outro negócio. */
let env: SchedulingEnv;
let app: FastifyInstance;
beforeAll(async () => {
  env = await startWaitlistEnv();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it.each([
  ['GET', ''],
  ['POST', '/accept'],
  ['POST', '/dismiss'],
] as const)('%s /v1/consumer/offers/{offer_id}%s de outra pessoa ou de outro tenant responde 404', async (method, suffix) => {
  const [mine, other] = [await seedOffers(env, 2), await seedOffers(env, 1)];
  app = Fastify({ genReqId: () => newId() });
  problemHandler(app);
  registerOfferRoutes(app, { spaces: env.spaces, ports: mine.deps.ports, getRedis: async () => env.redis, gatewayToken: () => GW_TOKEN, releaseWaitlistOn: () => true, now: () => mine.clock.now });
  await mine.freed();
  const [offer, neighbour] = await mine.offers();
  const as = (subject: string) =>
    app.inject({
      method,
      url: `/v1/consumer/offers/${offer!.offerId}${suffix}`,
      headers: { [GATEWAY_TOKEN_HEADER]: GW_TOKEN, [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: subject, session_id: newId(), auth_time: 0 }), [ROLES_HEADER]: 'consumer', 'idempotency-key': newId() },
    });
  for (const subject of [neighbour!.consumerId, other.queue[0]!.consumerId, newId()]) expect((await as(subject)).statusCode).toBe(404);
  expect((await mine.offers()).map((o) => o.state)).toEqual(['sent', 'sent']);
  expect((await as(offer!.consumerId)).statusCode).toBeLessThan(300);
});

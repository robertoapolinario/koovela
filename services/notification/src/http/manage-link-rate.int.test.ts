import Fastify from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { authorizer, buildGateway } from '@koovela/gateway';
import { newId } from '@koovela/platform-outbox';
import { GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { httpPorts } from '../clients/ports.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { notificationPlugin } from '../plugin.ts';

let env: NotificationEnv;
beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

it('D7: outro código antes de 60 s responde 429 com o tempo de espera, e a falha da 003 segue 500', async () => {
  const tenantId = await env.provision();
  const spaces = env.openSpaces();
  const { token } = await new DbManageLinkStore(spaces).issue({ tenantId, appointmentId: newId(), consumerId: newId(), appointmentAt: new Date(Date.now() + 86_400_000) });
  // Como a 003 responde (services/identity/src/http/problem.ts).
  let identity = () => Response.json({ code: 'identity.otp_rate_limited', status: 429 }, { status: 429, headers: { 'retry-after': '42' } });
  const core = Fastify();
  await core.register(notificationPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    ports: httpPorts({ baseUrl: 'http://core.local', tokens: { identity: 'id-tok' }, fetch: async () => identity() }),
  });
  const gateway = await buildGateway({
    version: 't',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
    core: {
      coreUrl: 'http://core',
      gatewayToken: GW_TOKEN,
      authorize: authorizer({ context: async (a) => ({ subject_id: a.subject_id, roles: [] }) as never, record: async () => undefined }),
      fetch: (async (url: URL | string, init: RequestInit = {}) => {
        const r = await core.inject({ method: init.method as 'POST', url: new URL(String(url)).pathname, headers: init.headers as Record<string, string> });
        return new Response(r.body, { status: r.statusCode, headers: r.headers as Record<string, string> });
      }) as typeof fetch,
    },
  });
  const ask = () => gateway.inject({ method: 'POST', url: `/v1/a/${token}/otp/request` });

  const limited = await ask();
  expect(limited.statusCode, limited.body).toBe(429);
  expect(limited.headers['retry-after']).toBe('42');
  expect(limited.json()).toMatchObject({ code: 'identity.otp_rate_limited', detail: 'Aguarde 42 segundos para pedir outro código.' });

  identity = () => new Response('{}', { status: 503 });
  expect((await ask()).statusCode).toBe(500);
  await gateway.close();
  await core.close();
});

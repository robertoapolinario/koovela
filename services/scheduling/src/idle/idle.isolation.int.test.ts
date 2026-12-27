import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { currentTenant } from '@koovela/platform-tenancy';
import { assertIsolation, isolationTenants, registerIsolationCase, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, ownerHeaders, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { registerIdleRoutes } from '../http/idle.ts';
import { problemHandler } from '../http/problem.ts';

/** T042 (spec 014, REQ-FIL-060): a regra e os resultados do horário ocioso não aparecem no contexto de outro tenant. */
let env: SchedulingEnv;
let app: FastifyInstance;
beforeAll(async () => {
  env = await startWaitlistEnv();
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);
  app = Fastify({ genReqId: () => newId() });
  problemHandler(app);
  registerIdleRoutes(app, { spaces: env.spaces, ports: env.ports, gatewayToken: () => GW_TOKEN, releaseIdleOn: () => true });
  const routes: [string, (businessId: string) => { method: 'GET' | 'PUT'; url: string; payload?: object }][] = [
    ['GET /v1/tenant/idle-rule', (id) => ({ method: 'GET', url: `/v1/tenant/idle-rule?business_id=${id}` })],
    ['PUT /v1/tenant/idle-rule', (id) => ({ method: 'PUT', url: '/v1/tenant/idle-rule', payload: { business_id: id, enabled: true, discount_bps: 2000 } })],
    ['GET /v1/tenant/idle-rule/results', (id) => ({ method: 'GET', url: `/v1/tenant/idle-rule/results?business_id=${id}&from=2026-08-01&to=2026-08-31` })],
  ];
  for (const [name, request] of routes) {
    registerIsolationCase<WaitlistSeed>({
      domain: 'scheduling',
      name: `spec 014: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: () => seedWaitlist(env, currentTenant() as string),
      attempt: async (s) => ({ kind: 'endpoint', status: (await app.inject({ ...request(s.businessId), headers: ownerHeaders(currentTenant() as string) })).statusCode }),
    });
  }
}, 180_000);
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it('regra e resultados de outro tenant respondem 404', async () => {
  assertIsolation(await runIsolationMatrix());
});

it('o dono do negócio lê a própria regra e o próprio resultado', async () => {
  const s = await seedWaitlist(env, isolationTenants().a.tenant_id);
  for (const url of [`/v1/tenant/idle-rule?business_id=${s.businessId}`, `/v1/tenant/idle-rule/results?business_id=${s.businessId}&from=2026-08-01&to=2026-08-31`]) {
    expect((await app.inject({ url, headers: ownerHeaders(s.tenantId) })).statusCode, url).toBe(200);
  }
});

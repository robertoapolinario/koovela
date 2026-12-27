import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { assertIsolation, isolationTenants, registerIsolationCase, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, ownerHeaders, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { FREE_STARTS, NOW, openSchedule, seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { registerWaitlistStaffRoutes } from '../http/waitlist-staff.ts';
import { registerWaitlistRoutes } from '../http/waitlist.ts';
import { testNoteCrypto } from '../crypto.ts';
import { problemHandler } from '../http/problem.ts';
import { joinWaitlist } from './entry.ts';

/** T042 (spec 014, REQ-FIL-060): a fila de um negócio não aparece no contexto de outro tenant. */
let env: SchedulingEnv;
let app: FastifyInstance;
const consumerHeaders = (subject: string, tenantId?: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: subject, session_id: newId(), auth_time: 0 }),
  [ROLES_HEADER]: 'consumer',
  ...(tenantId ? { [TENANT_HEADER]: tenantId } : {}),
});

beforeAll(async () => {
  env = await startWaitlistEnv();
  const { a, b } = isolationTenants();
  await env.provision(a.tenant_id);
  await env.provision(b.tenant_id);
  app = Fastify({ genReqId: () => newId() });
  problemHandler(app);
  const opts = { spaces: env.spaces, ports: env.ports, getRedis: async () => null, gatewayToken: () => GW_TOKEN, releaseWaitlistOn: () => true, now: () => NOW };
  registerWaitlistRoutes(app, opts);
  registerWaitlistStaffRoutes(app, { ...opts, getNoteCrypto: testNoteCrypto });
  const staff: [string, (s: WaitlistSeed & { readonly entryId: string }) => { method: 'GET' | 'POST' | 'PUT'; url: string; payload?: object }][] = [
    ['GET /v1/tenant/waitlist', (s) => ({ method: 'GET', url: `/v1/tenant/waitlist?branch_id=${s.branchId}` })],
    ['POST /v1/tenant/waitlist/{entry_id}/book', (s) => ({ method: 'POST', url: `/v1/tenant/waitlist/${s.entryId}/book`, payload: { start: FREE_STARTS[0] } })],
    ['GET /v1/tenant/waitlist/settings', (s) => ({ method: 'GET', url: `/v1/tenant/waitlist/settings?business_id=${s.businessId}` })],
    ['PUT /v1/tenant/waitlist/settings', (s) => ({ method: 'PUT', url: '/v1/tenant/waitlist/settings', payload: { business_id: s.businessId, auto_offer_enabled: false } })],
  ];
  for (const [name, request] of staff) {
    registerIsolationCase<WaitlistSeed & { readonly entryId: string }>({
      domain: 'scheduling',
      name: `spec 014: ${name} de outro tenant`,
      kind: 'endpoint',
      seed: async () => {
        const s = await seedWaitlist(env, currentTenant() as string);
        await openSchedule(env, s);
        return { ...s, entryId: (await joinWaitlist(s.deps, s.join())).entry_id };
      },
      attempt: async (s) => ({ kind: 'endpoint', status: (await app.inject({ ...request(s), headers: { ...ownerHeaders(currentTenant() as string), 'idempotency-key': newId() } })).statusCode }),
    });
  }
  registerIsolationCase<WaitlistSeed>({
    domain: 'scheduling',
    name: 'spec 014: POST /v1/consumer/businesses/{slug}/waitlist na filial de outro tenant',
    kind: 'endpoint',
    seed: () => seedWaitlist(env, currentTenant() as string),
    attempt: async (s) => {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/consumer/businesses/${s.slug}/waitlist`,
        headers: { ...consumerHeaders(newId(), currentTenant() as string), 'idempotency-key': newId() },
        payload: { branch_id: s.branchId, item_kind: 'service', item_id: s.itemId, period_from: '2026-08-01', period_to: '2026-08-02' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento da fila de espera (spec 014)', () => {
  it('filial de outro tenant responde 404', async () => {
    assertIsolation(await runIsolationMatrix());
  });

  it('entrada de outra pessoa não aparece na lista nem pode ser cancelada', async () => {
    const s = await seedWaitlist(env, isolationTenants().a.tenant_id);
    const owner = newId();
    const { entry_id: id } = await joinWaitlist(s.deps, s.join({ consumerId: owner }));
    const as = (subject: string, method: 'GET' | 'DELETE') => app.inject({ method, url: `/v1/consumer/waitlist${method === 'DELETE' ? `/${id}` : ''}`, headers: consumerHeaders(subject) });
    const stranger = newId();
    expect((await as(stranger, 'GET')).json()).toEqual({ items: [] });
    expect((await as(stranger, 'DELETE')).statusCode).toBe(404);
    expect((await as(owner, 'GET')).json()).toMatchObject({ items: [{ entry_id: id }] });
    expect((await as(owner, 'DELETE')).statusCode).toBe(204);
  });
});

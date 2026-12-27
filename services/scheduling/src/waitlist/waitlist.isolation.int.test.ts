import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { assertIsolation, isolationTenants, registerIsolationCase, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { registerWaitlistRoutes } from '../http/waitlist.ts';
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
  registerWaitlistRoutes(app, { spaces: env.spaces, ports: env.ports, getRedis: async () => null, gatewayToken: () => GW_TOKEN, releaseWaitlistOn: () => true, now: () => NOW });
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

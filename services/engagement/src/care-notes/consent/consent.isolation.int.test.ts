import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { assertIsolation, isolationCases, isolationTenants, registerIsolationCase, runIsolationMatrix } from '@koovela/testing-isolation';
import { ACTOR_HEADER, currentTenant, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { GW_TOKEN, startEngagementEnv, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { engagementPlugin } from '../../plugin.ts';

let env: EngagementEnv;
let app: FastifyInstance;
const bizByTenant = new Map<string, string>();
const consumerByTenant = new Map<string, string>();

beforeAll(async () => {
  env = await startEngagementEnv();
  const { a, b } = isolationTenants();
  for (const t of [a, b]) {
    const tid = t.tenant_id as string;
    await env.provision(tid);
    bizByTenant.set(tid, newId());
    consumerByTenant.set(tid, newId());
  }
  const spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    careNotesEnabled: () => true,
    ports: {
      consumer: async () => ({ name: 'Cliente', pre_registered: false }),
      businesses: async (t) => [{ business_id: bizByTenant.get(t) ?? newId(), name: 'Negócio', health_restrictions: true }],
      businessDocument: async (t, bid) => ({
        business_id: bid,
        name: 'Negócio',
        person_type: 'company',
        document_formatted: 'CNPJ 11.222.333/0001-81',
        has_document: true,
      }),
      careOtpIssue: async () => ({ challenge_id: newId(), phone_masked: '+55 11 9****-4321', expires_at: new Date(Date.now() + 300_000).toISOString() }),
      careOtpVerify: async () => ({ verified: true }),
    },
  });

  registerIsolationCase<{ requestId: string; businessId: string; consumerId: string }>({
    domain: 'engagement-care-us1',
    name: 'spec 020 US1: GET /v1/tenant/care/consent-requests de outro tenant',
    kind: 'endpoint',
    seed: async () => {
      const tid = currentTenant() as string;
      const businessId = bizByTenant.get(tid)!;
      const consumerId = consumerByTenant.get(tid)!;
      const res = await app.inject({
        method: 'POST',
        url: '/v1/tenant/care/consent-requests',
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
          [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: tid, auth_time: 0 }),
          [TENANT_HEADER]: tid,
          [ROLES_HEADER]: 'owner',
        },
        payload: { consumer_id: consumerId, business_id: businessId, channel: 'counter_otp' },
      });
      expect(res.statusCode).toBe(202);
      return { requestId: (res.json() as { request_id: string }).request_id, businessId, consumerId };
    },
    attempt: async ({ businessId, consumerId }, { actor }) => {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/tenant/care/consent-requests?consumer_id=${consumerId}&business_id=${businessId}`,
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
          [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: actor.tenant_id, auth_time: 0 }),
          [TENANT_HEADER]: actor.tenant_id,
          [ROLES_HEADER]: 'owner',
        },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  registerIsolationCase<string>({
    domain: 'engagement-care-us1',
    name: 'spec 020 US1: POST /v1/tenant/care/consent-requests/{id}/otp de outro tenant',
    kind: 'endpoint',
    seed: async () => {
      const tid = currentTenant() as string;
      const businessId = bizByTenant.get(tid)!;
      const consumerId = consumerByTenant.get(tid)!;
      const res = await app.inject({
        method: 'POST',
        url: '/v1/tenant/care/consent-requests',
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
          [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: tid, auth_time: 0 }),
          [TENANT_HEADER]: tid,
          [ROLES_HEADER]: 'owner',
        },
        payload: { consumer_id: consumerId, business_id: businessId, channel: 'counter_otp' },
      });
      expect(res.statusCode).toBe(202);
      return (res.json() as { request_id: string }).request_id;
    },
    attempt: async (requestId, { actor }) => {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/tenant/care/consent-requests/${requestId}/otp`,
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
          [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: actor.tenant_id, auth_time: 0 }),
          [TENANT_HEADER]: actor.tenant_id,
          [ROLES_HEADER]: 'owner',
        },
        payload: { code: '123456' },
      });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });
}, 180_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant da spec 020 US1', () => {
  it('pedidos de consentimento de B respondem 404 para o tenant A; B→B encontra', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'engagement-care-us1');
    expect(cases).toHaveLength(2);
    assertIsolation(await runIsolationMatrix(cases));
  });
});

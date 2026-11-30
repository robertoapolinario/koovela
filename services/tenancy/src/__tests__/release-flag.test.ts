import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { businessRoutes, type BusinessApi } from '../http/business.ts';

// T068 — flag de liberação `tenancy.business_onboarding` ligada e desligada, no onboarding e na página
// pública (REQ-FLG-012/013).
// O `withFlag` usa o `describe` global; o Vitest deste pacote roda sem globais.
(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const api = {
  startOnboarding: async () => ({ tenant_state: 'provisioning' }),
  publicBusiness: async () => ({ kind: 'page', body: { status: 'published', name: 'Studio' }, businessId: newId(), branchId: null }),
} as unknown as BusinessApi;

withFlag('tenancy.business_onboarding', [true, false], (on, flags) => {
  async function app() {
    const a = Fastify({ genReqId: () => newId() });
    await a.register(businessRoutes, { api, gatewayToken: () => GW, releaseOn: () => Boolean(flags['tenancy.business_onboarding']) });
    return a;
  }
  it(on ? 'onboarding aceito e página publicada' : 'onboarding 404 e página indisponível', async () => {
    const a = await app();
    const start = await a.inject({
      method: 'POST',
      url: '/v1/onboarding/clients',
      headers: { [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0 }), 'idempotency-key': 'idem-flag-000001' },
      payload: { path: 'solo', business_name: 'Studio', vertical_code: 'nails' },
    });
    expect(start.statusCode).toBe(on ? 202 : 404);
    const page = await a.inject({ url: '/v1/public/studio', headers: { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: T } });
    expect(page.json()).toMatchObject({ status: on ? 'published' : 'unavailable' });
  });
});

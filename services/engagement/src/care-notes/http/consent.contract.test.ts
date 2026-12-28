import { readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { GW_TOKEN, startEngagementEnv, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { engagementPlugin } from '../../plugin.ts';

interface CareContract {
  readonly paths: Record<string, Record<string, { readonly responses: Record<string, { readonly content?: { readonly 'application/json': { readonly schema: unknown } } }> }>>;
  readonly components: { readonly schemas: Record<string, unknown> };
}
const doc = parse(readFileSync(new URL('../../../../../packages/contracts/openapi/care-records.openapi.yaml', import.meta.url), 'utf8')) as CareContract;
const local = (s: unknown) => JSON.parse(JSON.stringify(s).replaceAll('#/components/schemas/', 'care#/$defs/'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema({ $id: 'care', $defs: local(doc.components.schemas) });

function expectCareContract(path: string, method: string, status: string, body: unknown): void {
  const schema = doc.paths[path]?.[method]?.responses[status]?.content?.['application/json'].schema;
  expect(schema, `${method} ${path} ${status} sem schema`).toBeDefined();
  const validate = ajv.compile({ ...local(schema), unevaluatedProperties: false });
  expect(validate(body) ? [] : validate.errors).toEqual([]);
}

const SVC_TOKEN = 's'.repeat(40);
let env: EngagementEnv;
let app: FastifyInstance;
let tenantId: string;
let businessId: string;

beforeAll(async () => {
  env = await startEngagementEnv();
  tenantId = await env.provision();
  businessId = newId();
  const spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    careNotesEnabled: () => true,
    ports: {
      consumer: async () => ({ name: 'Ana Silva', pre_registered: false }),
      businesses: async () => [{ business_id: businessId, name: 'Clínica Esperança', health_restrictions: true }],
      businessDocument: async (_t, b) => ({
        business_id: b,
        name: 'Clínica Esperança',
        person_type: 'company',
        document_formatted: 'CNPJ 11.222.333/0001-81',
        has_document: true,
      }),
      careOtpIssue: async () => ({ challenge_id: newId(), phone_masked: '+55 11 9****-4321', expires_at: new Date(Date.now() + 300_000).toISOString() }),
      careOtpVerify: async (_t, i) => ({ verified: i.code === '123456' }),
    },
  });
}, 180_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const staffHeaders = (roles: string, kind: 'staff' | 'support' = 'staff') => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: newId(), session_id: newId(), tenant_id: tenantId, auth_time: 0 }),
  [TENANT_HEADER]: tenantId,
  [ROLES_HEADER]: roles,
});

const consumerHeaders = (consumerId: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: newId(), auth_time: 0 }),
});

// T010 — Contrato OpenAPI + imposição de papéis no servidor para US1.
describe('contrato e papéis do consentimento da spec 020 (T010)', () => {
  it('cumpre os contratos de getCareSettings, setCareSettings, requestCareConsent, confirmCounterOtp, link interno/público, listMyCareConsents e decideCareConsent', async () => {
    const consumerId = newId();

    const getSettings = await app.inject({ method: 'GET', url: '/v1/tenant/care/settings', headers: staffHeaders('owner') });
    expect(getSettings.statusCode).toBe(200);
    expectCareContract('/v1/tenant/care/settings', 'get', '200', getSettings.json());

    const putSettings = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/care/settings',
      headers: staffHeaders('owner'),
      payload: { business_id: businessId, notes_enabled: true },
    });
    expect(putSettings.statusCode).toBe(200);
    expectCareContract('/v1/tenant/care/settings', 'put', '200', putSettings.json());

    const reqLink = await app.inject({
      method: 'POST',
      url: '/v1/tenant/care/consent-requests',
      headers: staffHeaders('receptionist'),
      payload: { consumer_id: consumerId, business_id: businessId, channel: 'notice_link' },
    });
    expect(reqLink.statusCode).toBe(202);
    expectCareContract('/v1/tenant/care/consent-requests', 'post', '202', reqLink.json());

    const reqId = (reqLink.json() as { request_id: string }).request_id;
    const statusRes = await app.inject({
      method: 'GET',
      url: `/v1/tenant/care/consent-requests?consumer_id=${consumerId}&business_id=${businessId}`,
      headers: staffHeaders('professional'),
    });
    expect(statusRes.statusCode).toBe(200);
    expectCareContract('/v1/tenant/care/consent-requests', 'get', '200', statusRes.json());

    const issueInternal = await app.inject({
      method: 'POST',
      url: '/v1/internal/engagement/care-consents/link',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
      payload: { request_id: reqId },
    });
    expect(issueInternal.statusCode).toBe(200);
    expectCareContract('/v1/internal/engagement/care-consents/link', 'post', '200', issueInternal.json());
    const { token } = issueInternal.json() as { token: string };

    const openPublic = await app.inject({ method: 'GET', url: `/v1/a/care-consent/${token}` });
    expect(openPublic.statusCode).toBe(200);
    expectCareContract('/v1/a/care-consent/{token}', 'get', '200', openPublic.json());

    const myConsents = await app.inject({ method: 'GET', url: '/v1/consumer/care-consents', headers: consumerHeaders(consumerId) });
    expect(myConsents.statusCode).toBe(200);
    expectCareContract('/v1/consumer/care-consents', 'get', '200', myConsents.json());

    const decidePublic = await app.inject({
      method: 'POST',
      url: `/v1/a/care-consent/${token}/decision`,
      headers: { 'user-agent': 'KoovelaWeb/1.0' },
      payload: { decision: 'refuse', text_version: '1' },
    });
    expect(decidePublic.statusCode).toBe(200);
    expectCareContract('/v1/a/care-consent/{token}/decision', 'post', '200', decidePublic.json());

    // Balcão OTP
    const reqOtp = await app.inject({
      method: 'POST',
      url: '/v1/tenant/care/consent-requests',
      headers: staffHeaders('receptionist'),
      payload: { consumer_id: consumerId, business_id: businessId, channel: 'counter_otp' },
    });
    expect(reqOtp.statusCode).toBe(202);
    expectCareContract('/v1/tenant/care/consent-requests', 'post', '202', reqOtp.json());

    const otpReqId = (reqOtp.json() as { request_id: string }).request_id;
    const confirmOtp = await app.inject({
      method: 'POST',
      url: `/v1/tenant/care/consent-requests/${otpReqId}/otp`,
      headers: staffHeaders('receptionist'),
      payload: { code: '123456' },
    });
    expect(confirmOtp.statusCode).toBe(200);
    expectCareContract('/v1/tenant/care/consent-requests/{request_id}/otp', 'post', '200', confirmOtp.json());

    const revoke = await app.inject({
      method: 'PUT',
      url: `/v1/consumer/care-consents/${businessId}`,
      headers: { ...consumerHeaders(consumerId), 'user-agent': 'KoovelaApp/1.0' },
      payload: { decision: 'revoke', text_version: '1', channel: 'app' },
    });
    expect(revoke.statusCode).toBe(200);
    expectCareContract('/v1/consumer/care-consents/{business_id}', 'put', '200', revoke.json());
  });

  it('recusa no servidor quem não tem o papel exigido ou credencial válida', async () => {
    for (const role of ['manager', 'receptionist', 'professional']) {
      const r = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/care/settings',
        headers: staffHeaders(role),
        payload: { business_id: businessId, notes_enabled: false },
      });
      expect(r.statusCode).toBe(403);
    }

    const supportReq = await app.inject({
      method: 'POST',
      url: '/v1/tenant/care/consent-requests',
      headers: staffHeaders('support', 'support'),
      payload: { consumer_id: newId(), business_id: businessId, channel: 'counter_otp' },
    });
    expect(supportReq.statusCode).toBe(403);

    const staffAsConsumer = await app.inject({
      method: 'GET',
      url: '/v1/consumer/care-consents',
      headers: staffHeaders('owner'),
    });
    expect(staffAsConsumer.statusCode).toBe(403);

    const consumerAsTenant = await app.inject({
      method: 'GET',
      url: '/v1/tenant/care/settings',
      headers: consumerHeaders(newId()),
    });
    expect(consumerAsTenant.statusCode).toBe(403);

    const unauthInternal = await app.inject({
      method: 'POST',
      url: '/v1/internal/engagement/care-consents/link',
      payload: { request_id: newId() },
    });
    expect(unauthInternal.statusCode).toBe(401);
  });
});

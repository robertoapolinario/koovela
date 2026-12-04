import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { makeMockSpaces } from '../__tests__/mock-spaces.ts';
import { catalogPlugin } from '../plugin.ts';

// T038 — contrato de pacotes (/v1/tenant/catalog/packages) contra catalog.openapi.yaml.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/catalog.openapi.yaml`, 'utf8')) as {
  paths: Record<string, Record<string, Op>>;
  components: { schemas: Record<string, unknown> };
};
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const rewrite = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('#/components/schemas/', 'cat#/$defs/')) as object;
ajv.addSchema({ $id: 'cat', $defs: rewrite(openapi.components.schemas) });
const conforms = (path: string, method: string, status: number, body: unknown) => {
  if (status >= 400) {
    const v = ajv.getSchema('problem')!;
    return v(body) ? true : JSON.stringify(v.errors);
  }
  const s = openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema;
  if (!s) return `sem schema ${method} ${path} ${status}`;
  const v = ajv.compile(rewrite(s));
  return v(body) ? true : JSON.stringify(v.errors);
};

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const BZ = '0190f0a1-0000-7000-8000-0000000000b1';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const SVER = '0190f0a1-0000-7000-8000-0000000000f1';
const PK = '0190f0a1-0000-7000-8000-0000000000a3';
const PVER = '0190f0a1-0000-7000-8000-0000000000a4';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

function mockSpaces() {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [{ business_id: U(BZ), slug: 'clinica', vertical_code: 'dentistry', price_display: 'never', state: 'published', updated_at: now }],
    catalog_service: [{ service_id: U(SV), business_id: U(BZ), name: 'Sessão', visibility: 'public', all_branches: true, state: 'active' }],
    catalog_service_version: [{ service_version_id: U(SVER), service_id: U(SV), number: 1, duration_min: 50, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', amount_cents: 15000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now }],
    catalog_package: [{ package_id: U(PK), business_id: U(BZ), name: '5 Sessões', item_kind: 'service', item_id: U(SV), visibility: 'public', sell_channel: 'on_site_only', state: 'active', used: false, created_at: now, updated_at: now }],
    catalog_package_version: [{ package_version_id: U(PVER), package_id: U(PK), number: 1, sessions: 5, amount_cents: 65000n, currency: 'BRL', validity_days: 120, scope: 'all_branches', refund_rule: 'proportional_unused', refund_fee_cents: null, valid_from: now, status: 'current', author_id: U(T), created_at: now }],
  });
}

const staff = (roles = 'owner') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: T }),
  [ROLES_HEADER]: roles,
  [TENANT_HEADER]: T,
});

describe('contrato HTTP packages', () => {
  it('GET/POST/PATCH /v1/tenant/catalog/packages validam OpenAPI, canal em saúde e limites', async () => {
    const spaces = mockSpaces();
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: spaces.platform,
      spaces,
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      purge: async () => undefined,
      cache: false,
    });

    const list = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/packages?business_id=${BZ}`, headers: staff('reception') });
    expect(list.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/packages', 'get', 200, list.json())).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/packages',
      headers: staff('owner'),
      payload: {
        business_id: BZ,
        name: '8 Sessões',
        item_kind: 'service',
        item_id: SV,
        sessions: 8,
        price: { amount_cents: 96000, currency: 'BRL' },
        validity_days: 120,
        scope: 'all_branches',
        refund_rule: 'proportional_unused',
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().sell_channel).toBe('on_site_only');
    expect(conforms('/v1/tenant/catalog/packages', 'post', 201, created.json())).toBe(true);

    const badSessions = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/packages',
      headers: staff('owner'),
      payload: {
        business_id: BZ,
        name: '1 Sessão',
        item_kind: 'service',
        item_id: SV,
        sessions: 1,
        price: { amount_cents: 10000, currency: 'BRL' },
        validity_days: 60,
        scope: 'all_branches',
        refund_rule: 'none',
      },
    });
    expect(badSessions.statusCode).toBe(422);

    const updated = await app.inject({
      method: 'PATCH',
      url: `/v1/tenant/catalog/packages/${PK}`,
      headers: staff('owner'),
      payload: { sessions: 6 },
    });
    expect(updated.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/packages/{package_id}', 'patch', 200, updated.json())).toBe(true);

    await app.close();
  });
});

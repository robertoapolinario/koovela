import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { makeMockSpaces } from '../__tests__/mock-spaces.ts';
import { catalogPlugin } from '../plugin.ts';

// T031 — contrato de combos (/v1/tenant/catalog/combos) contra catalog.openapi.yaml.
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
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const SV1 = '0190f0a1-0000-7000-8000-0000000000e1';
const SV2 = '0190f0a1-0000-7000-8000-0000000000e2';
const SVER1 = '0190f0a1-0000-7000-8000-0000000000f1';
const SVER2 = '0190f0a1-0000-7000-8000-0000000000f2';
const CB = '0190f0a1-0000-7000-8000-0000000000a1';
const CVER = '0190f0a1-0000-7000-8000-0000000000a2';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

function mockSpaces() {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [{ business_id: U(BZ), slug: 'studio', vertical_code: 'nails', price_display: 'public', state: 'published', updated_at: now }],
    catalog_service: [
      { service_id: U(SV1), business_id: U(BZ), name: 'Mão', visibility: 'public', all_branches: true, state: 'active' },
      { service_id: U(SV2), business_id: U(BZ), name: 'Pé', visibility: 'public', all_branches: true, state: 'active' },
    ],
    catalog_service_version: [
      { service_version_id: U(SVER1), service_id: U(SV1), number: 1, duration_min: 30, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', amount_cents: 5000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now },
      { service_version_id: U(SVER2), service_id: U(SV2), number: 1, duration_min: 30, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', amount_cents: 5000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now },
    ],
    catalog_combo: [{ combo_id: U(CB), business_id: U(BZ), name: 'Pé e Mão', visibility: 'public', professional_rule: 'same_for_all', state: 'active', used: false, created_at: now, updated_at: now }],
    catalog_combo_version: [{ combo_version_id: U(CVER), combo_id: U(CB), number: 1, amount_cents: 8000n, currency: 'BRL', gap_min: 5, valid_from: now, status: 'current', sum_single_cents: 10000n, discount_cents: 2000n, author_id: U(T), created_at: now }],
    catalog_combo_step: [
      { combo_version_id: U(CVER), position: 0, service_id: U(SV1), service_version_id: U(SVER1), discount_share_cents: 1000n },
      { combo_version_id: U(CVER), position: 1, service_id: U(SV2), service_version_id: U(SVER2), discount_share_cents: 1000n },
    ],
  });
}

const staff = (roles = 'owner', scope?: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: T }),
  [ROLES_HEADER]: roles,
  [TENANT_HEADER]: T,
  ...(scope ? { [BRANCH_SCOPE_HEADER]: scope } : {}),
});

describe('contrato HTTP combos', () => {
  it('GET/POST/PATCH /v1/tenant/catalog/combos validam OpenAPI, limites e RBAC do proprietário', async () => {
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

    const list = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/combos?business_id=${BZ}`, headers: staff('manager', BR) });
    expect(list.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/combos', 'get', 200, list.json())).toBe(true);

    const mgrCreate = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/combos',
      headers: staff('manager', BR),
      payload: { business_id: BZ, name: 'X', steps: [SV1, SV2], price: { amount_cents: 8000, currency: 'BRL' } },
    });
    expect(mgrCreate.statusCode).toBe(403);

    const created = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/combos',
      headers: staff('owner'),
      payload: { business_id: BZ, name: 'Pé e Mão VIP', steps: [SV1, SV2], gap_min: 5, price: { amount_cents: 8000, currency: 'BRL' } },
    });
    expect(created.statusCode).toBe(201);
    expect(conforms('/v1/tenant/catalog/combos', 'post', 201, created.json())).toBe(true);

    const badSteps = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/combos',
      headers: staff('owner'),
      payload: { business_id: BZ, name: 'Só 1', steps: [SV1], price: { amount_cents: 4000, currency: 'BRL' } },
    });
    expect(badSteps.statusCode).toBe(422);

    const updated = await app.inject({
      method: 'PATCH',
      url: `/v1/tenant/catalog/combos/${CB}`,
      headers: staff('owner'),
      payload: { price: { amount_cents: 7500, currency: 'BRL' } },
    });
    expect(updated.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/combos/{combo_id}', 'patch', 200, updated.json())).toBe(true);

    await app.close();
  });
});

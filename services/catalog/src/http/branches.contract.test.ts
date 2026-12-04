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

// T019 — contrato de disponibilidade e preço próprio por filial (PUT /v1/tenant/catalog/services/{id}/branches/{branch_id}).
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
const BR2 = '0190f0a1-0000-7000-8000-0000000000c2';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const VER = '0190f0a1-0000-7000-8000-0000000000f1';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

function mockSpaces() {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [{ business_id: U(BZ), slug: 'studio', vertical_code: 'nails', price_display: 'public', state: 'published', updated_at: now }],
    catalog_service: [{ service_id: U(SV), business_id: U(BZ), group_id: null, position: 0, name: 'Manicure', description: '', visibility: 'public', all_branches: true, state: 'active', photo_media_ids: '[]', photo_media_urls: '[]', service_location_mode: 'on_premises', quote_mode: 'none', duration_rule: null, accepted_subject: 'self', used: false, created_at: now, updated_at: now }],
    catalog_service_version: [{ service_version_id: U(VER), service_id: U(SV), number: 1, duration_min: 45, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', amount_cents: 5000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now }],
  });
}

const staff = (roles = 'owner', scope?: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: T }),
  [ROLES_HEADER]: roles,
  [TENANT_HEADER]: T,
  ...(scope ? { [BRANCH_SCOPE_HEADER]: scope } : {}),
});

describe('contrato HTTP branch availability/override', () => {
  it('PUT /v1/tenant/catalog/services/{id}/branches/{branch_id} conforma com OpenAPI e escopo de gerente', async () => {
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

    const ok = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/catalog/services/${SV}/branches/${BR}`,
      headers: staff('owner'),
      payload: { available: true, price: { amount_cents: 7500, currency: 'BRL' } },
    });
    expect(ok.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/services/{service_id}/branches/{branch_id}', 'put', 200, ok.json())).toBe(true);

    const outOfScope = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/catalog/services/${SV}/branches/${BR2}`,
      headers: staff('manager', BR),
      payload: { available: false },
    });
    expect(outOfScope.statusCode).toBe(404);
    expect(conforms('/v1/tenant/catalog/services/{service_id}/branches/{branch_id}', 'put', 404, outOfScope.json())).toBe(true);

    const deny = await app.inject({
      method: 'PUT',
      url: `/v1/tenant/catalog/services/${SV}/branches/${BR}`,
      headers: staff('reception'),
      payload: { available: false },
    });
    expect(deny.statusCode).toBe(403);
    await app.close();
  });
});

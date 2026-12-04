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

// T011 — contrato de grupos, serviços, fotos (até 5), versões, sugestões, importação e back-office contra catalog.openapi.yaml.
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
  if (!s) return status === 204 ? true : `sem schema ${method} ${path} ${status}`;
  const v = ajv.compile(rewrite(s));
  return v(body) ? true : JSON.stringify(v.errors);
};

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const BZ = '0190f0a1-0000-7000-8000-0000000000b1';
const BZ2 = '0190f0a1-0000-7000-8000-0000000000b2';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const GP = '0190f0a1-0000-7000-8000-0000000000d1';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const VER = '0190f0a1-0000-7000-8000-0000000000f1';
const SG = '0190f0a1-0000-7000-8000-000000000011';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function mockSpaces() {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [
      { business_id: U(BZ), slug: 'studio', vertical_code: 'nails', price_display: 'public', state: 'published', updated_at: now },
      { business_id: U(BZ2), slug: 'studio-2', vertical_code: 'nails', price_display: 'public', state: 'draft', updated_at: now },
    ],
    catalog_branch_ref: [{ branch_id: U(BR), business_id: U(BZ), name: 'Centro', slug: null, state: 'active', updated_at: now }],
    catalog_service_group: [{ group_id: U(GP), business_id: U(BZ), name: 'Unhas', position: 0, created_at: now, updated_at: now }],
    catalog_service: [
      {
        service_id: U(SV),
        business_id: U(BZ),
        group_id: U(GP),
        position: 0,
        name: 'Manicure',
        description: 'Completa',
        visibility: 'public',
        all_branches: true,
        state: 'active',
        photo_media_ids: '[]',
        photo_media_urls: '[]',
        service_location_mode: 'on_premises',
        quote_mode: 'none',
        duration_rule: null,
        accepted_subject: 'self',
        used: false,
        created_at: now,
        updated_at: now,
      },
    ],
    catalog_service_version: [
      {
        service_version_id: U(VER),
        service_id: U(SV),
        number: 1,
        duration_min: 45,
        prep_min: 0,
        cleanup_min: 5,
        price_kind: 'fixed',
        amount_cents: 5000n,
        currency: 'BRL',
        valid_from: now,
        status: 'current',
        author_id: U(T),
        created_at: now,
      },
    ],
    catalog_service_suggestion: [
      { suggestion_id: U(SG), vertical_code: 'nails', name: 'Manicure clássica', short_description: 'Cutilagem', typical_duration_min: 45, position: 0, enabled: true, created_at: now, updated_at: now },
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
const admin = (roles = 'sre') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 }),
  [ROLES_HEADER]: roles,
});

function multipartPng() {
  const boundary = '----koovelaTestBoundary';
  const parts = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image_usage_declared"\r\n\r\ntrue\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`),
    TINY_PNG,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

describe('contrato HTTP services/groups/photos/suggestions/import', () => {
  async function boot() {
    const spaces = mockSpaces();
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: spaces.platform,
      spaces,
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      store: { put: async () => undefined },
      cdnBaseUrl: 'https://cdn.koovela.com',
      maxBytes: 5_000_000,
      purge: async () => undefined,
      cache: false,
    });
    return app;
  }

  it('grupos CRUD respeitam OpenAPI e RBAC', async () => {
    const app = await boot();
    const list = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/groups?business_id=${BZ}`, headers: staff('reception') });
    expect(list.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/groups', 'get', 200, list.json())).toBe(true);

    const deny = await app.inject({ method: 'POST', url: '/v1/tenant/catalog/groups', headers: staff('reception'), payload: { name: 'Novo' } });
    expect(deny.statusCode).toBe(403);
    expect(conforms('/v1/tenant/catalog/groups', 'post', 403, deny.json())).toBe(true);

    const created = await app.inject({ method: 'POST', url: '/v1/tenant/catalog/groups', headers: staff('owner'), payload: { business_id: BZ, name: 'Cabelo' } });
    expect(created.statusCode).toBe(201);
    expect(conforms('/v1/tenant/catalog/groups', 'post', 201, created.json())).toBe(true);
    await app.close();
  });

  it('serviços, versões, fotos, sugestões, importação e admin conformam com OpenAPI', async () => {
    const app = await boot();

    const list = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/services?business_id=${BZ}`, headers: staff('owner') });
    expect(list.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/services', 'get', 200, list.json())).toBe(true);

    const created = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/services',
      headers: staff('owner'),
      payload: { business_id: BZ, name: 'Corte', duration_min: 45, price_kind: 'fixed', price: { amount_cents: 6000, currency: 'BRL' } },
    });
    expect(created.statusCode).toBe(201);
    expect(conforms('/v1/tenant/catalog/services', 'post', 201, created.json())).toBe(true);

    const mgrDeny = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/services',
      headers: staff('manager', BR),
      payload: { business_id: BZ, name: 'Rede', duration_min: 30, price_kind: 'fixed', price: { amount_cents: 5000, currency: 'BRL' }, all_branches: true },
    });
    expect(mgrDeny.statusCode).toBe(403);

    const mp = multipartPng();
    const photo = await app.inject({
      method: 'POST',
      url: `/v1/tenant/catalog/services/${SV}/photos`,
      headers: { ...staff('owner'), 'content-type': mp.contentType },
      payload: mp.payload,
    });
    expect(photo.statusCode).toBe(201);
    expect(conforms('/v1/tenant/catalog/services/{service_id}/photos', 'post', 201, photo.json())).toBe(true);

    const vers = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/services/${SV}/versions`, headers: staff('owner') });
    expect(vers.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/services/{service_id}/versions', 'get', 200, vers.json())).toBe(true);

    const sugg = await app.inject({ method: 'GET', url: `/v1/tenant/catalog/suggestions?business_id=${BZ}`, headers: staff('owner') });
    expect(sugg.statusCode).toBe(200);
    expect(conforms('/v1/tenant/catalog/suggestions', 'get', 200, sugg.json())).toBe(true);

    const imp = await app.inject({
      method: 'POST',
      url: '/v1/tenant/catalog/import',
      headers: staff('owner'),
      payload: { source_business_id: BZ, target_business_id: BZ2 },
    });
    expect(imp.statusCode).toBe(201);
    expect(conforms('/v1/tenant/catalog/import', 'post', 201, imp.json())).toBe(true);

    const adminList = await app.inject({ method: 'GET', url: '/v1/admin/catalog/suggestions', headers: admin('growth') });
    expect(adminList.statusCode).toBe(200);
    expect(conforms('/v1/admin/catalog/suggestions', 'get', 200, adminList.json())).toBe(true);

    const adminCreate = await app.inject({
      method: 'POST',
      url: '/v1/admin/catalog/suggestions',
      headers: admin('sre'),
      payload: { vertical_code: 'nails', name: 'Spa dos pés', short_description: 'Hidratação e esfoliação', typical_duration_min: 50 },
    });
    expect(adminCreate.statusCode).toBe(201);
    expect(conforms('/v1/admin/catalog/suggestions', 'post', 201, adminCreate.json())).toBe(true);

    await app.close();
  });
});

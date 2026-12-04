import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER } from '@koovela/platform-tenancy';
import { makeMockSpaces } from '../__tests__/mock-spaces.ts';
import { catalogPlugin } from '../plugin.ts';

// T025 — contrato das 4 rotas internas de congelamento e resolução (`at`).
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

const SVC_TOK = 's'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const BZ = '0190f0a1-0000-7000-8000-0000000000b1';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const SV1 = '0190f0a1-0000-7000-8000-0000000000e1';
const SV2 = '0190f0a1-0000-7000-8000-0000000000e2';
const SVER1 = '0190f0a1-0000-7000-8000-0000000000f1';
const SVER2 = '0190f0a1-0000-7000-8000-0000000000f2';
const CB = '0190f0a1-0000-7000-8000-0000000000a1';
const CVER = '0190f0a1-0000-7000-8000-0000000000a2';
const PK = '0190f0a1-0000-7000-8000-0000000000a3';
const PVER = '0190f0a1-0000-7000-8000-0000000000a4';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

function mockSpaces() {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [{ business_id: U(BZ), slug: 'studio', vertical_code: 'nails', price_display: 'public', state: 'published', updated_at: now }],
    catalog_service: [
      { service_id: U(SV1), business_id: U(BZ), state: 'active', all_branches: true },
      { service_id: U(SV2), business_id: U(BZ), state: 'active', all_branches: true },
    ],
    catalog_service_branch: [
      { service_id: U(SV1), branch_id: U(BR), available: true },
      { service_id: U(SV2), branch_id: U(BR), available: true },
    ],
    catalog_service_version: [
      { service_version_id: U(SVER1), service_id: U(SV1), number: 1, duration_min: 45, prep_min: 5, cleanup_min: 5, price_kind: 'fixed', amount_cents: 6000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now },
      { service_version_id: U(SVER2), service_id: U(SV2), number: 1, duration_min: 30, prep_min: 5, cleanup_min: 5, price_kind: 'fixed', amount_cents: 6000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now },
    ],
    catalog_combo: [{ combo_id: U(CB), business_id: U(BZ), professional_rule: 'same_for_all', state: 'active' }],
    catalog_combo_version: [{ combo_version_id: U(CVER), combo_id: U(CB), number: 1, amount_cents: 9000n, currency: 'BRL', gap_min: 5, valid_from: now, status: 'current', sum_single_cents: 12000n, discount_cents: 3000n, author_id: U(T), created_at: now }],
    catalog_combo_step: [
      { combo_version_id: U(CVER), position: 0, service_id: U(SV1), service_version_id: U(SVER1), discount_share_cents: 1500n },
      { combo_version_id: U(CVER), position: 1, service_id: U(SV2), service_version_id: U(SVER2), discount_share_cents: 1500n },
    ],
    catalog_package: [{ package_id: U(PK), business_id: U(BZ), item_kind: 'service', item_id: U(SV1), sell_channel: 'online_and_on_site', state: 'active' }],
    catalog_package_version: [{ package_version_id: U(PVER), package_id: U(PK), number: 1, sessions: 5, amount_cents: 25000n, currency: 'BRL', validity_days: 90, scope: 'all_branches', refund_rule: 'proportional_unused', refund_fee_cents: null, valid_from: now, status: 'current', author_id: U(T), created_at: now }],
  });
}

describe('contrato HTTP API interna de catalog', () => {
  it('resolve versão de serviço, pacote, versão congelada por id e plano de combo conforme OpenAPI', async () => {
    const spaces = mockSpaces();
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: spaces.platform,
      spaces,
      gatewayToken: 'g'.repeat(40),
      serviceToken: SVC_TOK,
      cache: false,
    });

    const auth = { authorization: `Bearer ${SVC_TOK}`, [TENANT_HEADER]: T };
    const at = '2026-12-04T13:00:00.000Z';

    const unauth = await app.inject({ method: 'GET', url: `/v1/internal/catalog/services/${SV1}/version?branch_id=${BR}&at=${at}`, headers: { [TENANT_HEADER]: T } });
    expect(unauth.statusCode).toBe(401);

    const svc = await app.inject({ method: 'GET', url: `/v1/internal/catalog/services/${SV1}/version?branch_id=${BR}&at=${at}`, headers: auth });
    expect(svc.statusCode).toBe(200);
    expect(conforms('/v1/internal/catalog/services/{service_id}/version', 'get', 200, svc.json())).toBe(true);

    const pkg = await app.inject({ method: 'GET', url: `/v1/internal/catalog/packages/${PK}/version?at=${at}`, headers: auth });
    expect(pkg.statusCode).toBe(200);
    expect(conforms('/v1/internal/catalog/packages/{package_id}/version', 'get', 200, pkg.json())).toBe(true);

    const ver = await app.inject({ method: 'GET', url: `/v1/internal/catalog/versions/${SVER1}`, headers: auth });
    expect(ver.statusCode).toBe(200);
    expect(conforms('/v1/internal/catalog/versions/{version_id}', 'get', 200, ver.json())).toBe(true);

    const plan = await app.inject({ method: 'GET', url: `/v1/internal/catalog/combos/${CB}/plan?branch_id=${BR}&at=${at}`, headers: auth });
    expect(plan.statusCode).toBe(200);
    expect(conforms('/v1/internal/catalog/combos/{combo_id}/plan', 'get', 200, plan.json())).toBe(true);
    expect(plan.json().steps[0].prep_min).toBe(5);
    expect(plan.json().steps[0].cleanup_min).toBe(0);
    expect(plan.json().steps[1].prep_min).toBe(0);
    expect(plan.json().steps[1].cleanup_min).toBe(5);

    await app.close();
  });
});

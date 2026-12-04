import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { GATEWAY_TOKEN_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { makeMockSpaces } from '../__tests__/mock-spaces.ts';
import { catalogPlugin } from '../plugin.ts';

// T044 — contrato da vitrine pública: estética com preço + pacotes online vs saúde sem preço e sem on_site_only.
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
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const SVER = '0190f0a1-0000-7000-8000-0000000000f1';
const PK = '0190f0a1-0000-7000-8000-0000000000a3';
const PVER = '0190f0a1-0000-7000-8000-0000000000a4';
const U = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

function mockSpaces(priceDisplay: 'public' | 'never') {
  const now = new Date('2026-12-04T12:00:00.000Z');
  return makeMockSpaces({
    catalog_business_ref: [
      {
        business_id: U(BZ),
        slug: priceDisplay === 'never' ? 'clinica-sorriso' : 'studio-bela',
        vertical_code: priceDisplay === 'never' ? 'dentistry' : 'nails',
        price_display: priceDisplay,
        state: 'published',
        updated_at: now,
      },
    ],
    catalog_branch_ref: [{ branch_id: U(BR), business_id: U(BZ), name: 'Centro', slug: null, state: 'active', updated_at: now }],
    catalog_service: [
      {
        service_id: U(SV),
        business_id: U(BZ),
        group_id: null,
        position: 0,
        name: 'Atendimento',
        description: 'Detalhado',
        visibility: 'public',
        all_branches: true,
        state: 'active',
        photo_media_ids: '[]',
        photo_media_urls: JSON.stringify([{ media_id: 'm1', urls: { webp: { 768: 'https://cdn.koovela.com/t/x/m1/768.webp' } } }]),
        service_location_mode: 'on_premises',
        quote_mode: 'none',
        duration_rule: null,
        accepted_subject: 'self',
        used: false,
        created_at: now,
        updated_at: now,
      },
    ],
    catalog_service_version: [{ service_version_id: U(SVER), service_id: U(SV), number: 1, duration_min: 45, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', amount_cents: 8000n, currency: 'BRL', valid_from: now, status: 'current', author_id: U(T), created_at: now }],
    catalog_package: [{ package_id: U(PK), business_id: U(BZ), name: '5 Sessões', item_kind: 'service', item_id: U(SV), visibility: 'public', sell_channel: priceDisplay === 'never' ? 'on_site_only' : 'online_and_on_site', state: 'active', used: false, created_at: now, updated_at: now }],
    catalog_package_version: [{ package_version_id: U(PVER), package_id: U(PK), number: 1, sessions: 5, amount_cents: 35000n, currency: 'BRL', validity_days: 90, scope: 'all_branches', refund_rule: 'proportional_unused', refund_fee_cents: null, valid_from: now, status: 'current', author_id: U(T), created_at: now }],
  });
}

describe('contrato HTTP catálogo público', () => {
  it('estética exibe preços, fotos e pacotes online conforme OpenAPI', async () => {
    const spaces = mockSpaces('public');
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: spaces.platform,
      spaces,
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      cache: false,
    });
    const pub = { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: T };

    const res = await app.inject({ method: 'GET', url: '/v1/public/studio-bela/catalog', headers: pub });
    expect(res.statusCode).toBe(200);
    expect(conforms('/v1/public/{slug}/catalog', 'get', 200, res.json())).toBe(true);
    expect(res.json().price_display).toBe('public');
    expect(JSON.stringify(res.json())).toContain('8000');

    const item = await app.inject({ method: 'GET', url: `/v1/public/studio-bela/catalog/items/service/${SV}`, headers: pub });
    expect(item.statusCode).toBe(200);
    expect(conforms('/v1/public/{slug}/catalog/items/{item_kind}/{item_id}', 'get', 200, item.json())).toBe(true);
    expect(item.json().price.amount_cents).toBe(8000);
    await app.close();
  });

  it('saúde (price_display=never) oculta TODOS os campos monetários e pacotes on_site_only', async () => {
    const spaces = mockSpaces('never');
    const app = Fastify({ genReqId: () => newId() });
    await app.register(catalogPlugin, {
      db: spaces.platform,
      spaces,
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      cache: false,
    });
    const pub = { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: T };

    const res = await app.inject({ method: 'GET', url: '/v1/public/clinica-sorriso/catalog', headers: pub });
    expect(res.statusCode).toBe(200);
    expect(conforms('/v1/public/{slug}/catalog', 'get', 200, res.json())).toBe(true);
    expect(res.json().price_display).toBe('never');
    const text = JSON.stringify(res.json());
    expect(text).not.toContain('amount_cents');
    expect(text).not.toContain('price_per_session');
    expect(text).not.toContain('savings');
    expect(text).not.toContain('on_site_only');

    const item = await app.inject({ method: 'GET', url: `/v1/public/clinica-sorriso/catalog/items/service/${SV}`, headers: pub });
    expect(item.statusCode).toBe(200);
    expect(conforms('/v1/public/{slug}/catalog/items/{item_kind}/{item_id}', 'get', 200, item.json())).toBe(true);
    expect(JSON.stringify(item.json())).not.toContain('amount_cents');
    await app.close();
  });
});

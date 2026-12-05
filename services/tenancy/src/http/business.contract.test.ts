import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { businessRoutes, type BusinessApi } from './business.ts';

// T019/T029/T036/T044/T053/T059 — rotas da spec 005 contra contracts/business.openapi.yaml: onboarding,
// slug, negócio, prontidão, publicação, QR, filiais, clonagem, estados, horário, feriados, página
// pública (sem preço em saúde), visitas, cadastro, CNPJ, termos e ações do back-office.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/business.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const rewrite = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('#/components/schemas/', 'biz#/$defs/')) as object;
ajv.addSchema({ $id: 'biz', $defs: rewrite(openapi.components.schemas) });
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
const staff = (roles = 'owner', tenant: string | null = T, scope?: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, ...(tenant ? { tenant_id: tenant } : {}) }),
  [ROLES_HEADER]: roles,
  ...(tenant ? { [TENANT_HEADER]: tenant } : {}),
  ...(scope !== undefined ? { [BRANCH_SCOPE_HEADER]: scope } : {}),
});
const admin = (roles: string) => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 }), [ROLES_HEADER]: roles });
const publicHeaders = { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: T };
const progress = { tenant_id: T, tenant_state: 'provisioning', path: 'solo', current_step: 'business', steps: { account: 'done', business: 'pending', branches: 'done', services: 'pending', hours_team: 'pending', payee_kyc_nfse: 'optional' }, continues_in_background: false };
const hours = { timezone: 'America/Sao_Paulo', weekly: [{ weekday: 1, intervals: [{ start: '09:00', end: '18:00' }] }], exceptions: [{ date: '2027-01-01', kind: 'closed', intervals: [], source: 'suggested_holiday' }] };
const page = {
  status: 'published',
  business_id: BZ,
  name: 'Clínica Sorriso',
  vertical: { code: 'dentistry', category: 'Odontologia', customer_label: 'paciente' },
  description: '',
  logo_url: 'https://cdn.koovela.com/t/x/media/m/320.webp',
  cover_url: 'https://cdn.koovela.com/t/x/media/m/1280.webp',
  price_display: 'never',
  health_deposit: { amount_cents: 1, currency: 'BRL' },
  payment_mode: 'on_site_only',
  branches: [{ branch_id: BR, name: 'Centro', slug: null, address_display: 'Bela Vista, São Paulo/SP', public_geo_point: { lat: -23.56, lng: -46.65 }, timezone: 'America/Sao_Paulo', opening_hours_summary: ['seg 09:00–18:00'] }],
  og: { title: 'Clínica Sorriso', image: null, city: 'São Paulo/SP' },
};

const calls: Record<string, unknown[]> = {};
const log = (k: string, v: unknown) => ((calls[k] ??= []).push(v), undefined);
const api: BusinessApi = {
  startOnboarding: async (_a, idem, i) => (log('start', { idem, i }), progress),
  progress: async () => ({ ...progress, tenant_state: 'active', current_step: 'services' }),
  verticals: async () => [{ vertical_code: 'nails', cluster: 'A', category: 'Manicure e pedicure', customer_label: 'cliente', price_display: 'public' }],
  cep: async (c) => (c === '00000000' ? null : { cep: c, street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' }),
  checkSlug: async (s) => (s === 'app' ? { available: false, reason: 'reserved', suggestions: ['app-2'] } : { available: true, reason: null, suggestions: [] }),
  getProfile: async () => ({ person_type: 'company', document_masked: '11.222.333/0001-81', legal_name: 'X', trade_name: null, fiscal_address: null, onboarding_path: 'network' }),
  upsertProfile: async (_c, i) => (log('profile', i), { person_type: i.personType }),
  lookupCnpj: async (c) => (c.startsWith('0') ? null : { cnpj: c, legal_name: 'Studio Bela LTDA', trade_name: 'Studio Bela', address: null }),
  termsPending: async (t) => t === T,
  publishTerms: async (i) => void log('publishTerms', i),
  fakeEvent: async () => ({ event_id: newId() }),
  terms: async () => [{ document_type: 'terms', version: '2', url: 'https://koovela.com/termos/2', sha256: 'a'.repeat(64), accepted: false }],
  acceptTerms: async () => ({ acceptance_id: newId(), accepted_at: '2026-11-30T12:00:00.000Z' }),
  listBusinesses: async () => [{ business_id: BZ, name: 'Clínica Sorriso', state: 'draft' }],
  createBusiness: async (_c, i) => ({ business_id: BZ, name: i.name, state: 'draft' }),
  updateBusiness: async (_c, _id, p) => {
    if (p.slug === 'travado') throw new AppError('tenancy.slug_locked', 409);
    log('update', p);
    return { business_id: BZ };
  },
  readiness: async () => ({ can_publish: false, requirements: [{ key: 'terms_accepted', state: 'pending', blocking: true }, { key: 'kyc_approved', state: 'optional', blocking: false }], payment_mode: 'on_site_only' }),
  publish: async () => {
    throw new AppError('tenancy.publication_not_ready', 409);
  },
  unpublish: async () => undefined,
  uploadMedia: async (_c, _id, kind, body) => (log('media', { kind, size: body.length }), { media_id: newId(), kind, urls: {} }),
  qr: async (_c, _id, _b, format) => ({ body: format === 'pdf' ? new Uint8Array([37, 80, 68, 70]) : '<svg/>', contentType: format === 'pdf' ? 'application/pdf' : 'image/svg+xml', filename: `qr.${format}`, link: 'https://koovela.com/x?src=qr' }),
  visits: async () => ({ items: [{ date: '2026-11-30', branch_id: null, source: 'qr', visits: 3 }] }),
  listBranches: async () => [{ branch_id: BR, name: 'Centro', state: 'active' }],
  createBranch: async (_c, i) => (log('branch', i), { branch_id: BR }),
  updateBranch: async (c) => {
    if (!c.roles.includes('owner') && !c.roles.includes('manager')) throw new AppError('authz.forbidden', 403);
    return { branch_id: BR };
  },
  cloneBranch: async () => ({ branch_id: newId(), state: 'draft', cloned_from_branch_id: BR }),
  changeBranchState: async (_c, _id, to) => {
    if (to === 'closed') throw new AppError('tenancy.branch_has_future_appointments', 409);
    return { branch_id: BR, state: to };
  },
  getHours: async () => hours,
  setHours: async () => ({ appointments_outside: null, version: 2 }),
  holidays: async () => [{ date: '2027-01-01', name: 'Ano Novo', scope: 'national', holiday_code: 'BR:01-01' }],
  publicBusiness: async (_t, slug, branch) => (slug === 'despublicado' ? { kind: 'unavailable' } : branch === 'fechada' ? { kind: 'redirect_to_business', slug } : slug === 'nada' ? { kind: 'not_found' } : { kind: 'page', body: page, businessId: BZ, branchId: null }),
  recordVisit: async (_t, slug, branch, src) => void log('visit', { slug, branch, src }),
  depositRange: async () => null,
  setDepositRange: async (_a, i) => ({ min_cents: i.minCents, max_cents: i.maxCents, currency: 'BRL', version: 1 }),
  supportChangeSlug: async (_a, i) => ({ old_slug: i.oldSlug, new_slug: i.newSlug, old_state: i.blockOld ? 'blocked' : 'redirect' }),
  internalBranchHours: async () => ({ ...hours, version: 1 }),
  internalBusinessesSummary: async () => ({ items: [] }),
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(businessRoutes, { api, gatewayToken: () => GW, serviceToken: () => 's'.repeat(40), allowFakeEvents: false });
  return app;
}

describe('contrato da spec 005', () => {
  it('T019: startOnboarding (202, Idempotency-Key obrigatória), progresso, checkSlug, prontidão e publicação', async () => {
    const app = await build();
    const body = { path: 'solo', business_name: 'Marina Manicure', vertical_code: 'nails', solo_location: { cep: '01310-100', number: '1000', visibility: 'neighborhood' } };
    expect((await app.inject({ method: 'POST', url: '/v1/onboarding/clients', headers: staff('staff_no_tenant', null), payload: body })).statusCode).toBe(400);
    const r = await app.inject({ method: 'POST', url: '/v1/onboarding/clients', headers: { ...staff('staff_no_tenant', null), 'idempotency-key': 'idem-0000000001' }, payload: body });
    expect(r.statusCode).toBe(202);
    expect(conforms('/v1/onboarding/clients', 'post', 202, r.json())).toBe(true);
    expect(calls.start?.[0]).toMatchObject({ idem: 'idem-0000000001', i: { soloLocation: { cep: '01310100' } } });
    expect(conforms('/v1/onboarding/progress', 'get', 200, (await app.inject({ url: '/v1/onboarding/progress', headers: staff('staff_no_tenant', null) })).json())).toBe(true);
    expect(conforms('/v1/verticals', 'get', 200, (await app.inject({ url: '/v1/verticals' })).json())).toBe(true);
    expect(conforms('/v1/cep/{cep}', 'get', 200, (await app.inject({ url: '/v1/cep/01310100' })).json())).toBe(true);
    expect((await app.inject({ url: '/v1/cep/00000000' })).statusCode).toBe(404);
    expect(conforms('/v1/slugs/availability', 'get', 200, (await app.inject({ url: '/v1/slugs/availability?slug=app' })).json())).toBe(true);
    expect(conforms('/v1/tenant/businesses/{business_id}/readiness', 'get', 200, (await app.inject({ url: `/v1/tenant/businesses/${BZ}/readiness`, headers: staff() })).json())).toBe(true);
    const pub = await app.inject({ method: 'POST', url: `/v1/tenant/businesses/${BZ}/publish`, headers: staff() });
    expect(pub.statusCode).toBe(409);
    expect(conforms('/v1/tenant/businesses/{business_id}/publish', 'post', 409, pub.json())).toBe(true);
    expect((await app.inject({ method: 'PATCH', url: `/v1/tenant/businesses/${BZ}`, headers: staff(), payload: { slug: 'travado' } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/v1/tenant/businesses', headers: staff(), payload: { name: '   ', vertical_code: 'nails' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/tenant/businesses', headers: staff(), payload: { name: 'Segundo Negócio', vertical_code: 'nails' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'PATCH', url: `/v1/tenant/businesses/${BZ}`, headers: staff(), payload: { health_deposit_cents: 0 } })).statusCode).toBe(400);
    // Sem credencial do gateway: nada passa.
    expect((await app.inject({ url: '/v1/tenant/businesses' })).statusCode).toBe(401);
  });

  it('T029: filiais, clonagem, estados (409 com agendamentos futuros) e Recepção sem escrita', async () => {
    const app = await build();
    expect(conforms('/v1/tenant/branches', 'get', 200, (await app.inject({ url: `/v1/tenant/branches?business_id=${BZ}`, headers: staff() })).json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/tenant/branches', headers: staff(), payload: { business_id: BZ, name: 'Moema', timezone: 'America/Sao_Paulo', accessibility: ['elevator'] } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: `/v1/tenant/branches/${BR}/clone`, headers: staff() })).statusCode).toBe(201);
    const closed = await app.inject({ method: 'POST', url: `/v1/tenant/branches/${BR}/state`, headers: staff(), payload: { to_state: 'closed' } });
    expect(closed.statusCode).toBe(409);
    expect(conforms('/v1/tenant/branches/{branch_id}/state', 'post', 409, closed.json())).toBe(true);
    expect((await app.inject({ method: 'PATCH', url: `/v1/tenant/branches/${BR}`, headers: staff('receptionist', T, BR), payload: { contact_phone: '11999990000' } })).statusCode).toBe(403);
  });

  it('T036: QR em SVG e PDF e troca de slug só pelo Suporte ou SRE', async () => {
    const app = await build();
    const svg = await app.inject({ url: `/v1/tenant/businesses/${BZ}/qr`, headers: staff() });
    expect(svg.headers['content-type']).toContain('image/svg+xml');
    const pdf = await app.inject({ url: `/v1/tenant/businesses/${BZ}/qr?format=pdf`, headers: staff() });
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('qr.pdf');
    const payload = { new_slug: 'studio-novo', justification: 'Pedido do Proprietário, chamado 99', block_old: true };
    expect((await app.inject({ method: 'POST', url: '/v1/admin/slugs/studio-antigo/change', headers: admin('finance_ops'), payload })).statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/v1/admin/slugs/studio-antigo/change', headers: admin('support'), payload });
    expect(ok.json()).toEqual({ old_slug: 'studio-antigo', new_slug: 'studio-novo', old_state: 'blocked' });
    expect((await app.inject({ method: 'POST', url: '/v1/admin/slugs/studio-antigo/change', headers: admin('sre'), payload: { ...payload, justification: 'curta' } })).statusCode).toBe(400);
  });

  it('T044: página pública (saúde sem preço, com sinal), indisponível 200 + noindex, filial encerrada 301, visitas e mídia', async () => {
    const app = await build();
    const r = await app.inject({ url: '/v1/public/clinica-sorriso', headers: publicHeaders });
    expect(conforms('/v1/public/{slug}', 'get', 200, r.json())).toBe(true);
    expect(JSON.stringify(r.json())).not.toMatch(/price_cents|"price"/);
    expect(r.headers['cache-control']).toBe('public, s-maxage=60, stale-while-revalidate=300');
    const off = await app.inject({ url: '/v1/public/despublicado', headers: publicHeaders });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toEqual({ status: 'unavailable' });
    expect(off.headers['x-robots-tag']).toBe('noindex');
    const moved = await app.inject({ url: '/v1/public/clinica-sorriso?branch=fechada', headers: publicHeaders });
    expect(moved.statusCode).toBe(301);
    expect(moved.headers.location).toBe('/v1/public/clinica-sorriso');
    expect((await app.inject({ url: '/v1/public/nada', headers: publicHeaders })).statusCode).toBe(404);
    expect((await app.inject({ url: '/v1/public/clinica-sorriso' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/public/clinica-sorriso/visits', headers: publicHeaders, payload: { src: 'qr' } })).statusCode).toBe(204);
    expect(calls.visit?.at(-1)).toEqual({ slug: 'clinica-sorriso', branch: undefined, src: 'qr' });
    expect(conforms('/v1/tenant/businesses/{business_id}/visits', 'get', 200, (await app.inject({ url: `/v1/tenant/businesses/${BZ}/visits?from=2026-11-01&to=2026-11-30`, headers: staff() })).json())).toBe(true);
    const boundary = 'kv';
    const form = `--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\nlogo\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="l.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA\r\n--${boundary}--\r\n`;
    const up = await app.inject({ method: 'POST', url: `/v1/tenant/businesses/${BZ}/media`, headers: { ...staff(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: form });
    expect(up.statusCode).toBe(201);
    expect(calls.media?.at(-1)).toEqual({ kind: 'logo', size: 7 });
    // Faixa do sinal (D48): sem configuração → 404; SRE configura em centavos.
    expect((await app.inject({ url: '/v1/admin/settings/health-deposit-range', headers: admin('sre') })).statusCode).toBe(404);
    const put = await app.inject({ method: 'PUT', url: '/v1/admin/settings/health-deposit-range', headers: admin('sre'), payload: { min_cents: 1, max_cents: 2, currency: 'BRL', justification: 'Faixa aprovada (PEN-08)' } });
    expect(conforms('/v1/admin/settings/health-deposit-range', 'put', 200, put.json())).toBe(true);
    expect((await app.inject({ method: 'PUT', url: '/v1/admin/settings/health-deposit-range', headers: admin('support'), payload: { min_cents: 1, max_cents: 2, currency: 'BRL', justification: 'Faixa aprovada (PEN-08)' } })).statusCode).toBe(403);
  });

  it('T053: horário (semana, exceções) e feriados sugeridos', async () => {
    const app = await build();
    expect(conforms('/v1/tenant/branches/{branch_id}/opening-hours', 'get', 200, (await app.inject({ url: `/v1/tenant/branches/${BR}/opening-hours`, headers: staff() })).json())).toBe(true);
    const put = await app.inject({ method: 'PUT', url: `/v1/tenant/branches/${BR}/opening-hours`, headers: staff('manager', T, BR), payload: hours });
    expect(conforms('/v1/tenant/branches/{branch_id}/opening-hours', 'put', 200, put.json())).toBe(true);
    expect((await app.inject({ method: 'PUT', url: `/v1/tenant/branches/${BR}/opening-hours`, headers: staff(), payload: { ...hours, weekly: [{ weekday: 8, intervals: [] }] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/v1/tenant/branches/${BR}/opening-hours`, headers: staff(), payload: { ...hours, weekly: [{ weekday: 1, intervals: [{ start: '24:00', end: '25:00' }] }] } })).statusCode).toBe(400);
    expect((await app.inject({ url: `/v1/tenant/branches/${BR}/holiday-suggestions?year=2027`, headers: staff() })).json().items[0]).toMatchObject({ name: 'Ano Novo' });
  });

  it('T059: cadastro (documento só de dígitos), CNPJ e termos', async () => {
    const app = await build();
    expect((await app.inject({ method: 'PUT', url: '/v1/tenant/client-profile', headers: staff(), payload: { person_type: 'individual', document: '529.982.247-25', legal_name: 'Ana' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/v1/tenant/client-profile', headers: staff(), payload: { person_type: 'individual', document: '52998224725', legal_name: 'Ana' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/tenant/client-profile', headers: staff() })).json()).toMatchObject({ person_type: 'company', document_masked: '11.222.333/0001-81' });
    expect((await app.inject({ url: '/v1/tenant/cnpj-lookup/11222333000181', headers: staff() })).json()).toMatchObject({ legal_name: 'Studio Bela LTDA' });
    expect((await app.inject({ url: '/v1/tenant/cnpj-lookup/01222333000181', headers: staff() })).statusCode).toBe(404);
    expect((await app.inject({ url: '/v1/tenant/terms', headers: staff() })).json().items[0]).toMatchObject({ accepted: false });
    expect((await app.inject({ method: 'POST', url: '/v1/tenant/terms', headers: staff(), payload: { document_type: 'terms', version: '2', document_sha256: 'a'.repeat(64) } })).statusCode).toBe(201);
    // T063: rota interna do portão, só com a credencial do gateway.
    expect((await app.inject({ url: '/v1/internal/tenancy/terms-status', headers: publicHeaders })).json()).toEqual({ pending: true });
    expect((await app.inject({ url: '/v1/internal/tenancy/terms-status' })).statusCode).toBe(401);
    // CLI (T016/T027): credencial de serviço; eventos simulados desligados fora de local e teste.
    const bearer = { authorization: `Bearer ${'s'.repeat(40)}` };
    expect((await app.inject({ method: 'POST', url: '/v1/internal/tenancy/terms-documents', payload: { document_type: 'terms', version: '3', url: 'https://koovela.com/termos/3', sha256: 'a'.repeat(64) } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/internal/tenancy/terms-documents', headers: bearer, payload: { document_type: 'terms', version: '3', url: 'https://koovela.com/termos/3', sha256: 'a'.repeat(64) } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/v1/internal/tenancy/fake-events', headers: bearer, payload: { tenant_id: T, event_type: 'catalog.service.published.v1', data: {} } })).statusCode).toBe(404);
  });
});

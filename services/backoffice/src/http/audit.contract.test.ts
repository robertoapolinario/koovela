import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import type { AuditPage, QueryView } from '../audit/search.ts';
import { auditRoutes, type AuditService } from './audit.ts';

// T041 — searchAudit, exportAudit, listSeals e searchTenantAudit (e as auxiliares da G10) contra o OpenAPI.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/backoffice-audit-flags.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
ajv.addSchema({ $id: 'doc', components: openapi.components });
const conforms = (path: string, method: string, status: number, body: unknown) => {
  const schema = status >= 400 ? { $ref: 'problem' } : openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema;
  const v = ajv.compile(JSON.parse(JSON.stringify(schema).replace(/"#\/components/g, '"doc#/components')) as object);
  return v(body) ? true : JSON.stringify(v.errors);
};

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const h = (kind: 'platform_admin' | 'staff', roles: string, tenant?: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: newId(), session_id: newId(), auth_time: 0, ...(tenant ? { tenant_id: tenant } : {}) }),
  [ROLES_HEADER]: roles,
});
const item = { seq: 7, audit_id: newId(), occurred_at: '2026-11-20T10:00:00.000Z', category: 'tenant_admin', action: 'team.invite', result: 'allowed', actor_id: newId(), actor_profile: 'owner', actor_display_name: null, tenant_id: T, support_session_id: null, target_type: 'invitation', target_id: newId(), justification: null, ip: '203.0.113.0', request_id: newId(), correlation_id: newId(), source_domain: 'identity', details: {}, hash: 'ab'.repeat(32) } as const;
const pageOf = (): AuditPage => ({ ingested_until: '2026-11-20T10:00:05.000Z', next_cursor: '7', items: [item as never] });
const query = (o: Partial<QueryView> = {}): QueryView => ({ query_id: newId(), kind: 'search', status: 'pending', created_at: '2026-11-20T10:00:00.000Z', expires_at: null, result_url: null, record_count: null, ...o });
let lastTenant: string | null | undefined;
const service: AuditService = {
  async search(v, f) {
    lastTenant = v.tenantId;
    return f.from.startsWith('2026-01') ? { kind: 'async', query: query() } : { kind: 'page', page: pageOf() };
  },
  queries: async () => [query({ kind: 'export', status: 'ready', expires_at: '2026-11-21T10:00:00.000Z', result_url: '/v1/admin/audit/exports/x/download', record_count: 3 })],
  queryPage: async () => pageOf(),
  async requestExport(_v, _f, j) {
    if (j.length < 10) throw new AppError('audit.justification_required', 400);
    return query({ kind: 'export', expires_at: '2026-11-21T10:00:00.000Z' });
  },
  download: async () => ({ csv: 'seq\n7', proof: { algorithm: 'x', records: [{ seq: 7, hash: 'ab' }], seals: [] } }),
  seals: async () => [{ seal_date: '2026-11-19', first_seq: 1, last_seq: 6, record_count: 6, last_hash: 'cd'.repeat(32), merkle_root: 'ef'.repeat(32), external_uri: 's3://seals/a.json', written_at: '2026-11-20T01:00:00.000Z', status: 'written', attempts: 1 }],
  grantDpo: async () => ({ grant_id: newId(), expires_at: '2026-11-20T14:00:00.000Z' }),
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(auditRoutes, { service, gatewayToken: () => GW });
  return app;
}
const range = 'from=2026-11-20T00:00:00Z&to=2026-11-21T00:00:00Z';

describe('contrato da trilha', () => {
  it('searchAudit: página (200) e assíncrona (202); sem perfil da Gestão → 403; sem credencial → 401', async () => {
    const app = await build();
    const ok = await app.inject({ url: `/v1/admin/audit/records?${range}`, headers: h('platform_admin', 'sre') });
    expect(conforms('/v1/admin/audit/records', 'get', 200, ok.json())).toBe(true);
    const async = await app.inject({ url: '/v1/admin/audit/records?from=2026-01-01T00:00:00Z&to=2026-11-21T00:00:00Z', headers: h('platform_admin', 'sre') });
    expect(async.statusCode).toBe(202);
    expect(conforms('/v1/admin/audit/records', 'get', 202, async.json())).toBe(true);
    expect((await app.inject({ url: `/v1/admin/audit/records?${range}`, headers: h('platform_admin', 'owner') })).statusCode).toBe(403);
    expect((await app.inject({ url: `/v1/admin/audit/records?${range}` })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/admin/audit/records?from=x&to=y', headers: h('platform_admin', 'sre') })).statusCode).toBe(400);
  });

  it('listAuditQueries, getAuditQuery, exportAudit, downloadAuditExport, listSeals e grantDpoAccess', async () => {
    const app = await build();
    expect(conforms('/v1/admin/audit/queries', 'get', 200, (await app.inject({ url: '/v1/admin/audit/queries', headers: h('platform_admin', 'support') })).json())).toBe(true);
    expect(conforms('/v1/admin/audit/queries/{query_id}', 'get', 200, (await app.inject({ url: `/v1/admin/audit/queries/${newId()}`, headers: h('platform_admin', 'sre') })).json())).toBe(true);
    const exp = await app.inject({ method: 'POST', url: '/v1/admin/audit/exports', headers: h('platform_admin', 'finance_ops'), payload: { from: '2026-11-20T00:00:00Z', to: '2026-11-21T00:00:00Z', justification: 'Fechamento do trimestre' } });
    expect(exp.statusCode).toBe(202);
    expect(conforms('/v1/admin/audit/exports', 'post', 202, exp.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/audit/exports', headers: h('platform_admin', 'sre'), payload: { from: '2026-11-20T00:00:00Z', to: '2026-11-21T00:00:00Z', justification: 'curta' } })).statusCode).toBe(400);
    expect(conforms('/v1/admin/audit/exports/{query_id}/download', 'get', 200, (await app.inject({ url: `/v1/admin/audit/exports/${newId()}/download`, headers: h('platform_admin', 'sre') })).json())).toBe(true);
    expect(conforms('/v1/admin/audit/seals', 'get', 200, (await app.inject({ url: '/v1/admin/audit/seals', headers: h('platform_admin', 'sre') })).json())).toBe(true);
    expect((await app.inject({ url: '/v1/admin/audit/seals', headers: h('platform_admin', 'support') })).statusCode).toBe(403);
    const dpo = await app.inject({ method: 'POST', url: '/v1/admin/audit/dpo-access', headers: h('platform_admin', 'sre'), payload: { account_id: newId(), hours: 4, justification: 'Pedido de titular 42' } });
    expect(dpo.statusCode).toBe(201);
    expect(conforms('/v1/admin/audit/dpo-access', 'post', 201, dpo.json())).toBe(true);
  });

  it('searchTenantAudit: Proprietário, tenant sempre da credencial', async () => {
    const app = await build();
    const r = await app.inject({ url: `/v1/tenant/audit/records?${range}&support_only=true`, headers: h('staff', 'owner', T) });
    expect(conforms('/v1/tenant/audit/records', 'get', 200, r.json())).toBe(true);
    expect(lastTenant).toBe(T);
    expect((await app.inject({ url: `/v1/tenant/audit/records?${range}&tenant_id=${newId()}`, headers: h('staff', 'owner', T) })).statusCode).toBe(400);
    expect((await app.inject({ url: `/v1/tenant/audit/records?${range}`, headers: h('staff', 'manager', T) })).statusCode).toBe(403);
  });
});

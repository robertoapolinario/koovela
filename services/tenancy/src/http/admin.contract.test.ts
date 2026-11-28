import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import type { ListQuery, OpsActionCommand } from '../admin/service.ts';
import { adminRoutes, type AdminService } from './admin.ts';

// T068 — listTenantsForOps, runOpsAction, listMigrationRuns e listMigrationFailures contra
// packages/contracts/openapi/tenancy.openapi.yaml.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { operationId: string; responses: Record<string, { content?: { 'application/json': { schema: unknown } } }> };
const openapi = parse(readFileSync(`${contracts}openapi/tenancy.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const defs = JSON.parse(JSON.stringify(openapi.components.schemas).replaceAll('#/components/schemas/', 'ten#/$defs/'));
ajv.addSchema({ $id: 'ten', $defs: defs });
const responseOf = (path: string, method: string, status: string) =>
  JSON.parse(JSON.stringify(openapi.paths[path]?.[method]?.responses[status]?.content?.['application/json'].schema).replaceAll('#/components/schemas/', 'ten#/$defs/'));
const validate = (schema: unknown, body: unknown) => {
  const v = ajv.compile(schema as object);
  return v(body) ? true : JSON.stringify(v.errors);
};
const problem = (body: unknown) => validate({ $ref: 'problem' }, body);

const TOKEN = 'a'.repeat(40);
const TENANT = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const RUN = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e2a';
const OPERATOR = '7b1e5a9c-3d2f-4e8a-9b6c-1f0e2d3c4b5a';
const auth = { authorization: `Bearer ${TOKEN}`, 'x-koovela-operator': OPERATOR };

function fake() {
  const queries: ListQuery[] = [];
  const actions: OpsActionCommand[] = [];
  const service: AdminService = {
    async listTenants(q) {
      queries.push(q);
      return {
        items: [{ tenant_id: TENANT, state: 'migration_pending', state_reason: 'migration_failed', synthetic: true, domain_versions: { catalog: 1 }, pending_failures: 1, created_at: '2026-11-28T10:00:00.000Z', last_migrated_at: null }],
        next_cursor: '0190f0a12b3c7d4e8f506a7b8c9d0e1f',
      };
    },
    async listRuns() {
      return [{ run_id: RUN, kind: 'apply', status: 'running', target: { catalog: 2 }, canary_size: 1, succeeded: 10, failed: 1, pending: 39, eta_seconds: 120, started_at: '2026-11-28T10:00:00.000Z', finished_at: null }];
    },
    async listFailures(runId) {
      if (runId !== RUN) throw new AppError('tenancy.migration_run_not_found', 404, { vars: { run_id: runId } });
      return [{ tenant_id: TENANT, domain: 'catalog', version: 2, error_code: 'er_dup_entry', error_detail: 'migration=catalog/0002_note; phase=expand; errno=1062; sqlstate=23000' }];
    },
    async runAction(cmd) {
      actions.push(cmd);
      if (cmd.action === 'archive') throw new AppError('tenancy.transition_not_allowed', 409, { vars: { from: 'active', to: 'archived' } });
      return { action_id: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eff', status: actions.filter((a) => a.idempotencyKey === cmd.idempotencyKey).length > 1 ? 'duplicate' : 'accepted' };
    },
  };
  return { service, queries, actions };
}

async function build(opts: { token?: string | undefined } = {}) {
  const f = fake();
  const app = Fastify({ genReqId: () => newId() });
  await app.register(adminRoutes, { service: f.service, token: 'token' in opts ? opts.token : TOKEN });
  return { app, ...f };
}

describe('API de operação do tenancy (contrato)', () => {
  it('as quatro operações existem no contrato e no servidor', async () => {
    const { app } = await build();
    const ops: [string, string, string, string][] = [
      ['/v1/admin/tenancy/tenants', 'get', 'listTenantsForOps', '/v1/admin/tenancy/tenants'],
      ['/v1/admin/tenancy/actions', 'post', 'runOpsAction', '/v1/admin/tenancy/actions'],
      ['/v1/admin/tenancy/migration-runs', 'get', 'listMigrationRuns', '/v1/admin/tenancy/migration-runs'],
      ['/v1/admin/tenancy/migration-runs/{run_id}/failures', 'get', 'listMigrationFailures', '/v1/admin/tenancy/migration-runs/:run_id/failures'],
    ];
    for (const [path, method, id, route] of ops) {
      expect(openapi.paths[path]?.[method]?.operationId).toBe(id);
      expect(app.hasRoute({ method: method.toUpperCase() as 'GET' | 'POST', url: route })).toBe(true);
    }
  });

  it('listTenantsForOps: página no formato do contrato e filtros repassados', async () => {
    const { app, queries } = await build();
    const res = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants?state=migration_pending&domain=catalog&version_below=2&limit=10', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(validate(responseOf('/v1/admin/tenancy/tenants', 'get', '200'), res.json())).toBe(true);
    expect(queries[0]).toEqual({ state: 'migration_pending', domain: 'catalog', versionBelow: 2, cursor: undefined, limit: 10 });
  });

  it.each([
    ['estado fora do contrato', 'state=quebrado'],
    ['limite acima de 200', 'limit=500'],
    ['domínio sem version_below', 'domain=catalog'],
    ['parâmetro desconhecido', 'ordem=desc'],
  ])('listTenantsForOps com %s → 400', async (_n, qs) => {
    const { app } = await build();
    const res = await app.inject({ method: 'GET', url: `/v1/admin/tenancy/tenants?${qs}`, headers: auth });
    expect(res.statusCode).toBe(400);
    expect(problem(res.json())).toBe(true);
  });

  it('listMigrationRuns e listMigrationFailures no formato do contrato', async () => {
    const { app } = await build();
    const runs = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/migration-runs', headers: auth });
    expect(validate(responseOf('/v1/admin/tenancy/migration-runs', 'get', '200'), runs.json())).toBe(true);
    const failures = await app.inject({ method: 'GET', url: `/v1/admin/tenancy/migration-runs/${RUN}/failures`, headers: auth });
    expect(failures.statusCode).toBe(200);
    expect(validate(responseOf('/v1/admin/tenancy/migration-runs/{run_id}/failures', 'get', '200'), failures.json())).toBe(true);
    const unknown = await app.inject({ method: 'GET', url: `/v1/admin/tenancy/migration-runs/${TENANT}/failures`, headers: auth });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: 'tenancy.migration_run_not_found' });
  });

  it('runOpsAction: 202 no formato do contrato, com ator, IP do cliente, chave e request_id', async () => {
    const { app, actions } = await build();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenancy/actions',
      headers: { ...auth, 'idempotency-key': 'k-1', 'x-koovela-client-ip': '203.0.113.7' },
      payload: { action: 'reprocess', run_id: RUN, justification: 'reprocessar o tenant que falhou' },
    });
    expect(res.statusCode).toBe(202);
    expect(validate(responseOf('/v1/admin/tenancy/actions', 'post', '202'), res.json())).toBe(true);
    expect(actions[0]).toMatchObject({ action: 'reprocess', runId: RUN, idempotencyKey: 'k-1', ip: '203.0.113.7', actor: { type: 'sre', id: OPERATOR } });
    expect(actions[0]?.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it.each([
    ['sem Idempotency-Key', {}, { action: 'suspend', tenant_id: TENANT, justification: 'pedido do cliente' }],
    ['sem justificativa', { 'idempotency-key': 'k' }, { action: 'suspend', tenant_id: TENANT }],
    ['justificativa curta', { 'idempotency-key': 'k' }, { action: 'suspend', tenant_id: TENANT, justification: 'curta' }],
    ['ação fora do contrato', { 'idempotency-key': 'k' }, { action: 'purge', tenant_id: TENANT, justification: 'pedido do cliente' }],
    ['campo fora do contrato', { 'idempotency-key': 'k' }, { action: 'suspend', tenant_id: TENANT, justification: 'pedido do cliente', force: true }],
  ])('runOpsAction %s → 400, nada executado', async (_n, headers, payload) => {
    const { app, actions } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/admin/tenancy/actions', headers: { ...auth, ...headers }, payload });
    expect(res.statusCode).toBe(400);
    expect(problem(res.json())).toBe(true);
    expect(actions).toEqual([]);
  });

  it('runOpsAction recusada pelo domínio → 409 em Problem Details', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/admin/tenancy/actions', headers: { ...auth, 'idempotency-key': 'k' }, payload: { action: 'archive', tenant_id: TENANT, justification: 'encerramento do contrato' } });
    expect(res.statusCode).toBe(409);
    expect(problem(res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code: 'tenancy.transition_not_allowed' });
  });

  it('sem credencial de serviço → 401; sem operador (o gateway não repassou o Access) → 403', async () => {
    const { app } = await build();
    const none = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants' });
    expect(none.statusCode).toBe(401);
    const noOperator = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { authorization: `Bearer ${TOKEN}` } });
    expect(noOperator.statusCode).toBe(403);
    expect(problem(noOperator.json())).toBe(true);
    expect(noOperator.json()).toMatchObject({ code: 'tenancy.operator_required' });
    const email = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { authorization: `Bearer ${TOKEN}`, 'x-koovela-operator': 'ana@koovela.com' } });
    expect(email.statusCode).toBe(400);
    const { app: closed } = await build({ token: undefined });
    expect((await closed.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: auth })).statusCode).toBe(401);
  });
});

describe('G03 com a credencial da Gestão (spec 003, T068)', () => {
  it('com a credencial do gateway configurada, exige o ator da Gestão repassado por ele', async () => {
    const { encodeActor } = await import('@koovela/platform-tenancy');
    const GW = 'g'.repeat(40);
    const f = fake();
    const app = Fastify({ genReqId: () => newId() });
    await app.register(adminRoutes, { service: f.service, token: TOKEN, gatewayToken: () => GW });
    const base = { authorization: `Bearer ${TOKEN}`, 'x-koovela-operator': 'sre-1' };
    expect((await app.inject({ url: '/v1/admin/tenancy/migration-runs', headers: base })).statusCode).toBe(403);
    const actor = (kind: string) => encodeActor({ kind: kind as 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 });
    expect((await app.inject({ url: '/v1/admin/tenancy/migration-runs', headers: { ...base, 'x-koovela-gateway-token': GW, 'x-koovela-actor': actor('staff') } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/v1/admin/tenancy/migration-runs', headers: { ...base, 'x-koovela-gateway-token': GW, 'x-koovela-actor': actor('platform_admin') } })).statusCode).toBe(200);
  });
});

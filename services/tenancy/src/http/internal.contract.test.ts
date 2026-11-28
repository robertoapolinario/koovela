import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import type { TransitionCommandInput } from '../views.ts';
import { internalRoutes, type InternalService, type ProvisionCommand } from './internal.ts';

// T024 — provisionTenant e getTenantStatus; T060 — transitionTenant; contra packages/contracts/openapi/tenancy.openapi.yaml.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
const openapi = parse(readFileSync(`${contracts}openapi/tenancy.openapi.yaml`, 'utf8')) as {
  paths: Record<string, Record<string, { operationId: string }>>;
  components: { schemas: Record<string, unknown> };
};
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
ajv.addSchema({ $id: 'ten', $defs: JSON.parse(JSON.stringify(openapi.components.schemas).replaceAll('#/components/schemas/', 'ten#/$defs/')) });
const valid = (name: string, body: unknown) => {
  const v = name === 'Problem' ? ajv.getSchema('problem')! : ajv.getSchema(`ten#/$defs/${name}`)!;
  return v(body) ? true : JSON.stringify(v.errors);
};

const TOKEN = 'k'.repeat(40);
const TENANT = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const REQUEST = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eaa';

function fake(): InternalService & { calls: ProvisionCommand[]; transitions: TransitionCommandInput[] } {
  const calls: ProvisionCommand[] = [];
  const transitions: TransitionCommandInput[] = [];
  return {
    calls,
    transitions,
    async transition(cmd) {
      transitions.push(cmd);
      if (cmd.to === 'active' && cmd.tenantId === TENANT && cmd.reason === 'arquivado') throw new AppError('tenancy.transition_not_allowed', 409, { vars: { from: 'archived', to: 'active' } });
      return { tenant_id: cmd.tenantId, state: cmd.to, state_reason: cmd.to === 'active' ? null : cmd.reasonCode, synthetic: true, domain_versions: { catalog: 3 }, pending_failures: 0, created_at: '2026-11-28T10:00:00.000Z', last_migrated_at: null };
    },
    async provision(cmd) {
      calls.push(cmd);
      if (cmd.tenantId === '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e99') throw new AppError('tenancy.provisioning_in_progress', 409);
      return { request_id: REQUEST, tenant_id: cmd.tenantId, status: 'pending', attempts: 0 };
    },
    async status(id) {
      if (id !== TENANT) return undefined;
      return { tenant_id: TENANT, state: 'active', state_reason: null, synthetic: true, domain_versions: { catalog: 3 }, pending_failures: 0, created_at: '2026-11-28T10:00:00.000Z', last_migrated_at: null };
    },
  };
}

async function build(opts: { allowFaultInjection?: boolean; token?: string | undefined } = {}) {
  const service = fake();
  const app = Fastify({ genReqId: () => newId() }); // como o runtime core
  await app.register(internalRoutes, { service, token: 'token' in opts ? opts.token : TOKEN, allowFaultInjection: opts.allowFaultInjection ?? false });
  return { app, service };
}
const auth = { authorization: `Bearer ${TOKEN}` };

describe('API interna do tenancy (contrato)', () => {
  it('as operações provisionTenant e getTenantStatus existem no contrato e no servidor', async () => {
    const { app } = await build();
    expect(openapi.paths['/v1/internal/tenancy/tenants']?.post?.operationId).toBe('provisionTenant');
    expect(openapi.paths['/v1/internal/tenancy/tenants/{tenant_id}']?.get?.operationId).toBe('getTenantStatus');
    expect(app.hasRoute({ method: 'POST', url: '/v1/internal/tenancy/tenants' })).toBe(true);
    expect(app.hasRoute({ method: 'GET', url: '/v1/internal/tenancy/tenants/:tenant_id' })).toBe(true);
  });

  it('POST 202 com ProvisioningRequest, ator SRE e chave de idempotência', async () => {
    const { app, service } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, 'idempotency-key': 'k-1', 'x-koovela-operator': 'sre-ana' }, payload: { tenant_id: TENANT, synthetic: true } });
    expect(res.statusCode).toBe(202);
    expect(valid('ProvisioningRequest', res.json())).toBe(true);
    expect(service.calls[0]).toMatchObject({ tenantId: TENANT, idempotencyKey: 'k-1', synthetic: true, actor: { type: 'sre', id: 'sre-ana' } });
    expect(service.calls[0]?.injectFailures).toBeUndefined();
  });

  it('GET 200 com Tenant', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${TENANT}`, headers: auth });
    expect(res.statusCode).toBe(200);
    expect(valid('Tenant', res.json())).toBe(true);
  });

  it.each([
    ['sem credencial', {}, 401, 'platform.unauthorized'],
    ['credencial errada', { authorization: `Bearer ${'x'.repeat(40)}` }, 401, 'platform.unauthorized'],
  ])('%s → %s em Problem Details', async (_n, headers, status, code) => {
    const { app } = await build();
    const res = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${TENANT}`, headers });
    expect(res.statusCode).toBe(status);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(valid('Problem', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code });
  });

  it('sem token configurado, recusa tudo (fechado por padrão)', async () => {
    const { app } = await build({ token: undefined });
    const res = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${TENANT}`, headers: auth });
    expect(res.statusCode).toBe(401);
  });

  it.each([
    ['sem Idempotency-Key', {}, { tenant_id: TENANT }],
    ['tenant_id que não é UUIDv7', { 'idempotency-key': 'k' }, { tenant_id: '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b' }],
    ['campo fora do contrato', { 'idempotency-key': 'k' }, { tenant_id: TENANT, extra: 1 }],
    ['chave longa demais', { 'idempotency-key': 'k'.repeat(129) }, { tenant_id: TENANT }],
  ])('%s → 400', async (_n, headers, payload) => {
    const { app, service } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, ...headers }, payload });
    expect(res.statusCode).toBe(400);
    expect(valid('Problem', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code: 'platform.validation_failed' });
    expect(service.calls).toEqual([]);
  });

  it('operador com e-mail é recusado (nunca PII como ator)', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, 'idempotency-key': 'k', 'x-koovela-operator': 'ana@koovela.com' }, payload: { tenant_id: TENANT } });
    expect(res.statusCode).toBe(400);
  });

  it('GET de tenant desconhecido → 404 tenancy.tenant_not_found', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'GET', url: '/v1/internal/tenancy/tenants/0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e00', headers: auth });
    expect(res.statusCode).toBe(404);
    expect(valid('Problem', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code: 'tenancy.tenant_not_found', title: 'Tenant não encontrado' });
  });

  it('em nome de um tenant (X-Tenant-Id), só enxerga o próprio: outro → 404', async () => {
    const { app } = await build();
    const own = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${TENANT}`, headers: { ...auth, 'x-tenant-id': TENANT } });
    expect(own.statusCode).toBe(200);
    const other = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${TENANT}`, headers: { ...auth, 'x-tenant-id': '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e00' } });
    expect(other.statusCode).toBe(404);
    expect(other.json()).toMatchObject({ code: 'tenancy.tenant_not_found' });
  });

  it('conflito do domínio → 409 em Problem Details', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, 'idempotency-key': 'k' }, payload: { tenant_id: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e99' } });
    expect(res.statusCode).toBe(409);
    expect(valid('Problem', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code: 'tenancy.provisioning_in_progress' });
  });

  it('X-Koovela-Inject-Failure só vale em local/test', async () => {
    const off = await build();
    await off.app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, 'idempotency-key': 'k', 'x-koovela-inject-failure': '3' }, payload: { tenant_id: TENANT } });
    expect(off.service.calls[0]?.injectFailures).toBeUndefined();
    const on = await build({ allowFaultInjection: true });
    await on.app.inject({ method: 'POST', url: '/v1/internal/tenancy/tenants', headers: { ...auth, 'idempotency-key': 'k', 'x-koovela-inject-failure': '3' }, payload: { tenant_id: TENANT } });
    expect(on.service.calls[0]?.injectFailures).toBe(3);
  });

  // --- T060: transitionTenant ---
  const url = `/v1/internal/tenancy/tenants/${TENANT}/transitions`;

  it('a operação transitionTenant existe no contrato e no servidor', async () => {
    const { app } = await build();
    expect(openapi.paths['/v1/internal/tenancy/tenants/{tenant_id}/transitions']?.post?.operationId).toBe('transitionTenant');
    expect(app.hasRoute({ method: 'POST', url: '/v1/internal/tenancy/tenants/:tenant_id/transitions' })).toBe(true);
  });

  it('POST 200 com Tenant; ator, motivo, código e correlation_id chegam ao domínio', async () => {
    const { app, service } = await build();
    const res = await app.inject({ method: 'POST', url, headers: { ...auth, 'idempotency-key': 't-1', 'x-koovela-operator': 'sre-ana' }, payload: { to_state: 'suspended', reason: 'pedido do SRE', reason_code: 'sre_request' } });
    expect(res.statusCode).toBe(200);
    expect(valid('Tenant', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ state: 'suspended', state_reason: 'sre_request' });
    expect(service.transitions[0]).toMatchObject({ tenantId: TENANT, to: 'suspended', reason: 'pedido do SRE', reasonCode: 'sre_request', idempotencyKey: 't-1', actor: { type: 'sre', id: 'sre-ana' } });
    expect(service.transitions[0]?.correlationId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('o corpo do contrato (TransitionCommand) valida o que o servidor aceita', () => {
    expect(valid('TransitionCommand', { to_state: 'archived', reason: 'encerramento' })).toBe(true);
    expect(valid('TransitionCommand', { to_state: 'migration_pending', reason: 'x' })).not.toBe(true);
  });

  it.each([
    ['sem Idempotency-Key', {}, { to_state: 'suspended', reason: 'x' }],
    ['estado fora do contrato', { 'idempotency-key': 'k' }, { to_state: 'migration_pending', reason: 'x' }],
    ['sem motivo', { 'idempotency-key': 'k' }, { to_state: 'suspended' }],
    ['motivo com e-mail (PII)', { 'idempotency-key': 'k' }, { to_state: 'suspended', reason: 'pedido de ana@cliente.com' }],
    ['motivo com CPF (PII)', { 'idempotency-key': 'k' }, { to_state: 'suspended', reason: 'titular 123.456.789-09' }],
    ['motivo longo demais', { 'idempotency-key': 'k' }, { to_state: 'suspended', reason: 'x'.repeat(501) }],
    ['reason_code fora do padrão', { 'idempotency-key': 'k' }, { to_state: 'suspended', reason: 'x', reason_code: 'Billing Overdue' }],
    ['campo fora do contrato', { 'idempotency-key': 'k' }, { to_state: 'suspended', reason: 'x', force: true }],
  ])('%s → 400', async (_n, headers, payload) => {
    const { app, service } = await build();
    const res = await app.inject({ method: 'POST', url, headers: { ...auth, ...headers }, payload });
    expect(res.statusCode).toBe(400);
    expect(valid('Problem', res.json())).toBe(true);
    expect(service.transitions).toEqual([]);
  });

  it('transição proibida → 409 tenancy.transition_not_allowed em Problem Details', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'POST', url, headers: { ...auth, 'idempotency-key': 'k' }, payload: { to_state: 'active', reason: 'arquivado' } });
    expect(res.statusCode).toBe(409);
    expect(valid('Problem', res.json())).toBe(true);
    expect(res.json()).toMatchObject({ code: 'tenancy.transition_not_allowed', title: 'Transição não permitida' });
  });
});

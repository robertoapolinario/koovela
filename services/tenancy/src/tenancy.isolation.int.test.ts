import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db as migratorDb, ensureDomainUser } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { createGate, createTenancyDb, runWithTenant, type TenancyDb as ResolverDb } from '@koovela/platform-tenancy';
import { runWithContext } from '@koovela/platform-tenant-context';
import { assertIsolation, ISOLATION_SEED, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { seedTenants } from '@koovela/testing-tenants';
import { startRegistry, type RegistryEnv } from './__tests__/registry-env.ts';
import { registerTenancyIsolationCases, type CatalogDb } from './isolation.cases.ts';
import { tenancyPlugin } from './plugin.ts';
import { provisionWithRetry, requestProvisioning } from './provisioning/provision.ts';
import { gateStateOf } from './tenants.ts';

// Suíte de isolamento (spec 002, US3; REQ-TEN-044; quickstart §4): portão de merge (pnpm test:isolation).
const TOKEN = 'i'.repeat(40);
let env: RegistryEnv;
let resolver: ResolverDb<CatalogDb>;
const closers: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  env = await startRegistry();
  // A e B do gerador determinístico, provisionados de verdade (schema, baseline, grants).
  const { a, b } = isolationTenants();
  const provisioned = await seedTenants(2, async (t) => {
    const req = await requestProvisioning(env.db, { tenantId: t.tenant_id, idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'isolation' }, correlationId: newId() });
    expect(await provisionWithRetry({ db: env.db, migrator: env.admin, baselines: env.baselines }, req.request_id)).toBe('succeeded');
  }, ISOLATION_SEED);
  expect(provisioned.map((t) => t.tenant_id)).toEqual([a.tenant_id, b.tenant_id]);

  await ensureDomainUser(env.root, 'catalog', 'svc_catalog', 'pc');
  process.env.MYSQL_USER_CATALOG = 'svc_catalog';
  process.env.MYSQL_PASSWORD_CATALOG = 'pc';
  const expected = Object.fromEntries(env.baselines.map((x) => [x.domain, x.version]));
  const gate = createGate({ load: (id) => gateStateOf(env.db, id, expected) });
  resolver = createTenancyDb<CatalogDb>({ domain: 'catalog', host: env.admin.host, port: env.admin.port, gate });
  const app = Fastify({ genReqId: () => newId() });
  app.addHook('onRequest', (_req, _reply, done) => runWithContext({ request_id: newId(), correlation_id: newId() }, done));
  await app.register(tenancyPlugin, { db: env.db, serviceToken: TOKEN, allowFaultInjection: false, gauges: false, environment: 'test' });
  const locks = migratorDb(env.admin);
  const probe = migratorDb(env.admin);
  closers.push(() => app.close(), () => resolver.destroy(), () => locks.destroy(), () => probe.destroy());
  registerTenancyIsolationCases({ app, serviceToken: TOKEN, resolver, locks, probe, cache: new Map(), objects: new Map() });
});
afterAll(async () => {
  for (const c of closers) await c();
  await env?.stop();
});

describe('suíte de isolamento', () => {
  it('contexto A → recurso de B = não encontrado, em todos os casos registrados', async () => {
    expect(isolationCases().length).toBeGreaterThanOrEqual(7);
    const results = await runIsolationMatrix();
    console.table(results);
    assertIsolation(results);
  });

  it('sem contexto de tenant → tenancy.context_missing', async () => {
    expect(() => resolver.forTenant()).toThrow(expect.objectContaining({ code: 'tenancy.context_missing' }));
    await expect(resolver.forActiveTenant()).rejects.toMatchObject({ code: 'tenancy.context_missing' });
  });

  it('tenant suspenso → tenancy.tenant_suspended', async () => {
    const t = newId();
    const req = await requestProvisioning(env.db, { tenantId: t, idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'isolation' }, correlationId: newId() });
    await provisionWithRetry({ db: env.db, migrator: env.admin, baselines: env.baselines }, req.request_id);
    await env.db.updateTable('tenancy_tenant').set({ state: 'suspended' }).where('schema_name', '=', `t_${t.replaceAll('-', '')}`).execute();
    await expect(runWithTenant(t, () => resolver.forActiveTenant())).rejects.toMatchObject({ code: 'tenancy.tenant_suspended', status: 403 });
  });
});

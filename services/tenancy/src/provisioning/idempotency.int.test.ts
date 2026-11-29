import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startRegistry, type RegistryEnv } from '../__tests__/registry-env.ts';
import { provisionWithRetry, requestProvisioning, runProvisioning, type ProvisionDeps } from './provision.ts';

// T025 — a mesma idempotency_key devolve o mesmo request_id sem novo schema; dois pedidos
// simultâneos geram uma só execução (REQ-TEN-021/022).
let env: RegistryEnv;
let deps: ProvisionDeps;
beforeAll(async () => {
  env = await startRegistry();
  deps = { db: env.db, migrator: env.admin, baselines: env.baselines, backoffMs: 1 };
});
afterAll(async () => env?.stop());

const actor = { type: 'sre' as const, id: 'sre-test' };
const cmd = (tenantId: string, key: string) => ({ tenantId, idempotencyKey: key, synthetic: true, actor, correlationId: newId() });
const count = async (q: string) => Number((await sql<{ n: number }>`${sql.raw(q)}`.execute(env.root)).rows[0]?.n);
const schemas = () => count("SELECT COUNT(*) AS n FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 't\\_%'");

describe('idempotência do provisionamento', () => {
  it('mesma chave → mesmo request_id, sem segundo schema nem segunda transição', async () => {
    const tenant = newId();
    const a = await requestProvisioning(env.db, cmd(tenant, 'idem-1'));
    expect(await provisionWithRetry(deps, a.request_id)).toBe('succeeded');
    const before = await schemas();
    const b = await requestProvisioning(env.db, cmd(tenant, 'idem-1'));
    expect(b.request_id).toBe(a.request_id);
    expect(b.status).toBe('succeeded');
    expect(await runProvisioning(deps, b.request_id)).toBe('done');
    expect(await schemas()).toBe(before);
    const transitions = await env.db.selectFrom('tenancy_tenant_state_transition').select(['from_state', 'to_state']).where('tenant_id', '=', uuidToBin(tenant)).orderBy('occurred_at').execute();
    expect(transitions).toEqual([
      { from_state: null, to_state: 'provisioning' },
      { from_state: 'provisioning', to_state: 'active' },
    ]);
  });

  it('chave nova para tenant já ativo → 409, sem tocar no schema', async () => {
    const tenant = newId();
    const a = await requestProvisioning(env.db, cmd(tenant, 'idem-2'));
    await provisionWithRetry(deps, a.request_id);
    await expect(requestProvisioning(env.db, cmd(tenant, 'idem-2b'))).rejects.toMatchObject({ code: 'tenancy.transition_not_allowed', status: 409 });
  });

  it('chave reaproveitada para outro tenant → 409 tenancy.idempotency_conflict', async () => {
    await requestProvisioning(env.db, cmd(newId(), 'idem-3'));
    await expect(requestProvisioning(env.db, cmd(newId(), 'idem-3'))).rejects.toMatchObject({ code: 'tenancy.idempotency_conflict' });
  });

  it('pedidos simultâneos com a mesma chave → um pedido e uma execução', async () => {
    const tenant = newId();
    const views = await Promise.all(Array.from({ length: 8 }, () => requestProvisioning(env.db, cmd(tenant, 'idem-4'))));
    expect(new Set(views.map((v) => v.request_id)).size).toBe(1);
    const id = views[0]!.request_id;
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => runProvisioning(deps, id)));
    expect(outcomes.filter((o) => o === 'succeeded')).toHaveLength(1);
    expect(outcomes.every((o) => ['succeeded', 'busy', 'done'].includes(o))).toBe(true);
    const req = await env.db.selectFrom('tenancy_provisioning_request').select(['attempts', 'status']).where('tenant_id', '=', uuidToBin(tenant)).execute();
    expect(req).toEqual([{ attempts: 1, status: 'succeeded' }]);
  });

  it('chaves diferentes simultâneas para o mesmo tenant → um só pedido aceito', async () => {
    const tenant = newId();
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => requestProvisioning(env.db, cmd(tenant, `idem-5-${i}`))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'tenancy.provisioning_in_progress' });
  });

  it('o tenant ativo tem o schema t_<hex32>, as tabelas da baseline, as versões e os grants', async () => {
    const tenant = newId();
    await provisionWithRetry(deps, (await requestProvisioning(env.db, cmd(tenant, 'idem-6'))).request_id);
    const schema = `t_${tenant.replaceAll('-', '')}`;
    const tables = await sql<{ name: string }>`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${schema} ORDER BY 1`.execute(env.root);
    expect(tables.rows.map((r) => r.name)).toEqual(['_migrations', 'catalog_category', 'catalog_price_history', 'catalog_service']);
    const versions = await env.db.selectFrom('tenancy_tenant_domain_version').select(['domain', 'version', 'phase']).where('tenant_id', '=', uuidToBin(tenant)).execute();
    expect(versions).toEqual([{ domain: 'catalog', version: 2, phase: 'expand' }]);
    const grants = await sql<{ t: string; p: string }>`SELECT TABLE_NAME AS t, GROUP_CONCAT(PRIVILEGE_TYPE ORDER BY PRIVILEGE_TYPE) AS p
      FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = ${schema} AND GRANTEE = "'r_catalog'@'%'" GROUP BY TABLE_NAME ORDER BY 1`.execute(env.root);
    expect(grants.rows).toEqual([
      { t: 'catalog_category', p: 'DELETE,INSERT,SELECT,UPDATE' },
      { t: 'catalog_price_history', p: 'INSERT,SELECT' },
      { t: 'catalog_service', p: 'DELETE,INSERT,SELECT,UPDATE' },
    ]);
    const outbox = await env.db.selectFrom('tenancy_outbox').select('event_type').where('payload', 'like', `%${tenant}%`).orderBy('created_at').execute();
    expect(outbox.map((o) => o.event_type)).toEqual(['tenancy.tenant.provisioning_requested.v1', 'tenancy.tenant.provisioned.v1']);
  });
});

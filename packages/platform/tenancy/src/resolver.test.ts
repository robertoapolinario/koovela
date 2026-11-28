import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, type CompiledQuery } from 'kysely';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { currentContext, runWithContext } from '@koovela/platform-tenant-context';
import { currentTenant, runWithTenant, runWithTenantFromHeaders, runWithTenantFromMessage, tenantHeaders, TENANT_HEADER } from './context.ts';
import { createGate } from './gating.ts';
import { createTenancyDb } from './resolver.ts';

// T007 — REQ-TEN-040/041/042.
const A = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const B = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e20';

interface Db {
  catalog_service: { service_id: string };
}

/** Dialeto sem banco: guarda o SQL compilado e conta quantos pools foram criados. */
function capturing() {
  const queries: CompiledQuery[] = [];
  let pools = 0;
  const dialect = {
    createAdapter: () => new MysqlAdapter(),
    createDriver: () => {
      pools += 1;
      const d = new DummyDriver();
      const acquire = d.acquireConnection.bind(d);
      d.acquireConnection = async () => {
        const conn = await acquire();
        return {
          executeQuery: async (q: CompiledQuery) => {
            queries.push(q);
            return { rows: [] };
          },
          streamQuery: conn.streamQuery.bind(conn),
        };
      };
      return d;
    },
    createIntrospector: (db: Kysely<unknown>) => new MysqlIntrospector(db),
    createQueryCompiler: () => new MysqlQueryCompiler(),
  };
  return { dialect, queries, pools: () => pools };
}

describe('resolvedor de schema', () => {
  it('sem contexto de tenant recusa com tenancy.context_missing e nunca cai num tenant padrão', () => {
    const c = capturing();
    const tdb = createTenancyDb<Db>({ domain: 'catalog', dialect: () => c.dialect });
    let err: unknown;
    try {
      tdb.forTenant();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('tenancy.context_missing');
  });

  it('com contexto aponta para t_<hex32> do tenant, com um pool só por domínio', async () => {
    const c = capturing();
    const tdb = createTenancyDb<Db>({ domain: 'catalog', dialect: () => c.dialect });
    await runWithTenant(A, () => tdb.forTenant().selectFrom('catalog_service').selectAll().execute());
    await runWithTenant(B, () => tdb.forTenant().selectFrom('catalog_service').selectAll().execute());
    expect(c.queries.map((q) => q.sql)).toEqual([
      'select * from `t_0190f0a12b3c7d4e8f506a7b8c9d0e1f`.`catalog_service`',
      'select * from `t_0190f0a12b3c7d4e8f506a7b8c9d0e20`.`catalog_service`',
    ]);
    expect(c.pools()).toBe(1);
    await tdb.destroy();
  });

  it('espaço global só pelos nomes conhecidos', async () => {
    const c = capturing();
    const tdb = createTenancyDb<Db>({ domain: 'tenancy', dialect: () => c.dialect });
    await tdb.global('koovela_platform').selectFrom('catalog_service').selectAll().execute();
    expect(c.queries[0]?.sql).toBe('select * from `koovela_platform`.`catalog_service`');
    expect(() => tdb.global('mysql' as never)).toThrow(/espaço global/);
  });

  it('runWithTenant preserva o request_id e o correlation_id da requisição', async () => {
    await runWithContext({ request_id: 'r1', correlation_id: 'c1' }, async () => {
      await runWithTenant(A, async () => {
        expect(currentContext()).toMatchObject({ request_id: 'r1', correlation_id: 'c1', tenant_id: A });
      });
    });
  });

  it('propaga o tenant numa chamada entre domínios (cabeçalho HTTP interno)', async () => {
    const headers = await runWithTenant(A, async () => tenantHeaders());
    expect(headers).toEqual({ [TENANT_HEADER]: A });
    expect(tenantHeaders()).toEqual({});
    const seen = await runWithTenantFromHeaders({ 'X-Tenant-Id': A }, async () => currentTenant());
    expect(seen).toBe(A);
  });

  it('propaga o tenant por mensagem AMQP (tenant_id do envelope)', async () => {
    const seen = await runWithTenantFromMessage({ tenant_id: B, correlation_id: '0190f0a1-0000-7000-8000-000000000001' }, async () => currentContext());
    expect(seen).toMatchObject({ tenant_id: B, correlation_id: '0190f0a1-0000-7000-8000-000000000001' });
  });

  it('recusa tenant_id inválido vindo de cabeçalho', () => {
    expect(() => runWithTenantFromHeaders({ [TENANT_HEADER]: 'salao-agata' }, () => 1)).toThrow(/tenant_id/);
  });
});

describe('forActiveTenant (T055)', () => {
  it('passa pelo gating antes de devolver a conexão do schema do tenant', async () => {
    const states: Record<string, 'active' | 'suspended'> = { [A]: 'active', [B]: 'suspended' };
    const gate = createGate({ load: async (id) => ({ state: states[id] ?? 'active', lag: 0 }) });
    const { dialect, queries } = capturing();
    const db = createTenancyDb<Db>({ domain: 'catalog', dialect: () => dialect, gate });
    await runWithTenant(A, async () => (await db.forActiveTenant()).selectFrom('catalog_service').selectAll().execute());
    expect(queries.at(-1)?.sql).toContain(`\`t_${A.replaceAll('-', '')}\`.\`catalog_service\``);
    await expect(runWithTenant(B, () => db.forActiveTenant())).rejects.toMatchObject({ code: 'tenancy.tenant_suspended' });
    await expect(db.forActiveTenant()).rejects.toBeInstanceOf(AppError);
  });

  it('sem gate configurado, recusa', async () => {
    const c = capturing();
    const db = createTenancyDb<Db>({ domain: 'catalog', dialect: () => c.dialect });
    await expect(runWithTenant(A, () => db.forActiveTenant())).rejects.toThrow(/gate/);
  });
});

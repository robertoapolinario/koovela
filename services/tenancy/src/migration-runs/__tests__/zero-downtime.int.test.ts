import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureDomainUser } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { createTenancyDb, runWithTenant, uuidToBin, type TenancyDb as ResolverDb } from '@koovela/platform-tenancy';
import { runMigrations } from '../orchestrator.ts';
import { columnMigration, memMigration, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// T040 — sem indisponibilidade (REQ-TEN-032; quickstart §3): um gerador de carga de leitura e
// escrita, com a credencial do domínio e o código da versão anterior (sem as colunas novas),
// roda durante toda a migração e termina com zero erros.
interface CatalogDb {
  catalog_category: { id: Buffer; name: string };
  // Dinheiro em centavos, bigint (CONST: dinheiro em centavos).
  catalog_service: { id: Buffer; category_id: Buffer; price_cents: bigint };
}

let env: MigrationEnv;
let ids: string[];
let catalog: ResolverDb<CatalogDb>;

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(6);
  await ensureDomainUser(env.root, 'catalog', 'svc_catalog', 'pc');
  process.env.MYSQL_USER_CATALOG = 'svc_catalog';
  process.env.MYSQL_PASSWORD_CATALOG = 'pc';
  catalog = createTenancyDb<CatalogDb>({ domain: 'catalog', host: env.admin.host, port: env.admin.port, poolSize: 12 });
});
afterAll(async () => {
  await catalog?.destroy();
  await env?.stop();
});

/** Uma operação de cada tipo, como o código N-1 faria: cria categoria e serviço, lê, altera. */
async function op(tenantId: string): Promise<void> {
  await runWithTenant(tenantId, async () => {
    const db = catalog.forTenant();
    const cat = uuidToBin(newId());
    await db.insertInto('catalog_category').values({ id: cat, name: 'carga' }).execute();
    await db.insertInto('catalog_service').values({ id: uuidToBin(newId()), category_id: cat, price_cents: 1500n }).execute();
    await db.selectFrom('catalog_service').innerJoin('catalog_category', 'catalog_category.id', 'catalog_service.category_id').select(['catalog_service.id', 'catalog_service.price_cents', 'catalog_category.name']).limit(20).execute();
    await db.updateTable('catalog_category').set({ name: 'carga 2' }).where('id', '=', cat).execute();
  });
}

describe('migração sem indisponibilidade', () => {
  it('carga de leitura e escrita em todos os tenants durante a migração: zero erros', async () => {
    const errors: string[] = [];
    let ops = 0;
    let stop = false;
    const loops = ids.flatMap((id) =>
      [0, 1].map(async () => {
        while (!stop) {
          try {
            await op(id);
            ops++;
          } catch (e) {
            errors.push(`${(e as { code?: string }).code ?? ''} ${(e as Error).message}`.slice(0, 200));
          }
        }
      }),
    );
    while (ops < 60) await new Promise((r) => setTimeout(r, 20));

    const migrations = [
      ...env.catalog, // v2: ADD COLUMN note, ALGORITHM=INSTANT
      columnMigration(3, 'tier'),
      memMigration({
        version: 4,
        name: 'tier_index',
        phase: 'expand',
        up: async (db) => void (await sql`CREATE INDEX catalog_service_tier_idx ON catalog_service (tier) ALGORITHM=INPLACE LOCK=NONE`.execute(db)),
        down: async (db) => void (await sql`DROP INDEX catalog_service_tier_idx ON catalog_service ALGORITHM=INPLACE LOCK=NONE`.execute(db)),
      }),
      memMigration({
        version: 5,
        name: 'tier_backfill',
        phase: 'migrate',
        up: async (db) => {
          for (;;) {
            const r = await sql`UPDATE catalog_service SET tier = 'base' WHERE tier IS NULL LIMIT 500`.execute(db);
            if (Number(r.numAffectedRows ?? 0) === 0) break;
          }
        },
        down: async (db) => void (await sql`UPDATE catalog_service SET tier = NULL WHERE tier IS NOT NULL LIMIT 100000`.execute(db)),
      }),
    ];
    const opsBefore = ops;
    const run = await runMigrations(env.deps({ migrations, parallelism: 3 }));
    const opsDuring = ops - opsBefore;
    await new Promise((r) => setTimeout(r, 300));
    stop = true;
    await Promise.all(loops);

    expect(run).toMatchObject({ status: 'completed', succeeded: 6, failed: 0 });
    expect(errors).toEqual([]);
    expect(opsDuring).toBeGreaterThan(0);
    for (const id of ids) {
      expect(await env.versionOf(id)).toBe(5);
      expect(await env.columnsOf(id, 'catalog_service')).toEqual(['id', 'category_id', 'price_cents', 'note', 'tier']);
    }
  });
});

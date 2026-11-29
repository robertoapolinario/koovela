import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { applyBaseline, applyPending, BASELINES_FILE, db, generateBaseline, generateBaselines, loadDomainMigrations, structureOf, tenantMigrationsOf } from '../index.ts';

// T027 — baseline e "todas as migrações do zero" produzem a mesma estrutura (research R5), e a
// baseline versionada no repositório está em dia com as migrações de tenant de services/.
const HERE = fileURLToPath(new URL('.', import.meta.url));
const SERVICES = fileURLToPath(new URL('../../../../services/', import.meta.url));
const roots: string[] = [];

let mysql: StartedMySqlContainer;
let admin: { host: string; port: number; user: string; password: string };
beforeAll(async () => {
  mysql = await startMysql();
  admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
});
afterAll(async () => {
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
  await mysql?.stop();
});

function fixture(): string {
  const root = mkdtempSync(join(HERE, '.fixtures-'));
  roots.push(root);
  const dir = join(root, 'catalog', 'migrations');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '0001_service.ts'),
    `import { sql } from 'kysely';
export const phase = 'expand';
export async function up(db) {
  await db.schema.createTable('catalog_category').addColumn('id', 'binary(16)', (c) => c.primaryKey()).addColumn('name', 'varchar(80)', (c) => c.notNull()).execute();
  await db.schema.createTable('catalog_service')
    .addColumn('id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('category_id', 'binary(16)', (c) => c.notNull().references('catalog_category.id'))
    .addColumn('price_cents', 'integer', (c) => c.notNull())
    .addCheckConstraint('catalog_service_price_ck', sql\`price_cents >= 0\`)
    .execute();
  await db.schema.createIndex('catalog_service_category').on('catalog_service').column('category_id').execute();
}
export async function down(db) {
  await db.schema.dropTable('catalog_service').execute();
  await db.schema.dropTable('catalog_category').execute();
}
`,
  );
  writeFileSync(
    join(dir, '0002_note.ts'),
    `import { sql } from 'kysely';
export const phase = 'expand';
export async function up(db) { await sql\`ALTER TABLE catalog_service ADD COLUMN note VARCHAR(40) NULL, ALGORITHM=INSTANT\`.execute(db); }
export async function down(db) { await sql\`ALTER TABLE catalog_service DROP COLUMN note, ALGORITHM=INSTANT\`.execute(db); }
`,
  );
  return root;
}

const history = async (schema: string) =>
  (await sql<{ domain: string; version: number; phase: string; checksum: string }>`SELECT domain, version, phase, checksum FROM ${sql.id(schema, '_migrations')} ORDER BY version`.execute(db(admin))).rows;

describe('baseline de tenant', () => {
  it('baseline aplicada = todas as migrações do zero, com o mesmo histórico', async () => {
    const migrations = tenantMigrationsOf(await loadDomainMigrations(fixture(), 'catalog'));
    const fromZero = 't_0190f0a12b3c7d4e8f506a7b8c9d0e01';
    const viaBaseline = 't_0190f0a12b3c7d4e8f506a7b8c9d0e02';
    const root = db(admin);
    await sql`CREATE DATABASE ${sql.id(fromZero)}`.execute(root);
    await sql`CREATE DATABASE ${sql.id(viaBaseline)}`.execute(root);
    await applyPending(admin, fromZero, migrations);

    const baseline = await generateBaseline(admin, 'koovela_baseline_catalog', migrations);
    expect(baseline).toMatchObject({ domain: 'catalog', version: 2, phase: 'expand', tables: ['catalog_category', 'catalog_service'] });
    expect(baseline.checksum).toMatch(/^[0-9a-f]{64}$/);

    expect(await applyBaseline(admin, viaBaseline, baseline)).toBe(true);
    // repetir não reaplica (passo idempotente do provisionamento, REQ-TEN-024)
    expect(await applyBaseline(admin, viaBaseline, baseline)).toBe(false);

    expect(await structureOf(root, viaBaseline)).toEqual(await structureOf(root, fromZero));
    expect(await history(viaBaseline)).toEqual(await history(fromZero));
    // depois da baseline, não sobra migração pendente
    expect(await applyPending(admin, viaBaseline, migrations)).toEqual([]);
    await root.destroy();
  });

  it('recusa baseline adulterada', async () => {
    const migrations = tenantMigrationsOf(await loadDomainMigrations(fixture(), 'catalog'));
    const baseline = await generateBaseline(admin, 'koovela_baseline_catalog2', migrations);
    const schema = 't_0190f0a12b3c7d4e8f506a7b8c9d0e03';
    await sql`CREATE DATABASE ${sql.id(schema)}`.execute(db(admin));
    await expect(applyBaseline(admin, schema, { ...baseline, statements: [...baseline.statements, 'CREATE TABLE catalog_x (id INT)'] })).rejects.toThrow(/baseline_checksum_mismatch/);
  });

  it('a baseline versionada está em dia com services/ (regenerar: pnpm --filter @koovela/migrations baseline)', async () => {
    const generated = await generateBaselines(admin, SERVICES, 'koovela_baseline_repo');
    const committed = JSON.parse(readFileSync(BASELINES_FILE, 'utf8')) as unknown;
    expect(committed).toEqual(generated);
  });
});

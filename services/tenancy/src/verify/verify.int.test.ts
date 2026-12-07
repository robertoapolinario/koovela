import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db as migratorDb } from '@koovela/migrations';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import { startMigrationEnv, type MigrationEnv } from '../migration-runs/__tests__/migration-env.ts';
import { verifyTenants, type Drift } from './verify.ts';

// T082 — verificação diária (REQ-TEN-054): desvio de grant, de versão e de estrutura.
let env: MigrationEnv;
let ids: string[];
let root: Kysely<unknown>;

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(2);
  root = migratorDb(env.admin);
  await sql`CREATE ROLE IF NOT EXISTS 'r_intruso'`.execute(root);
});
afterAll(async () => {
  await root?.destroy();
  await env?.stop();
});

const verify = () => verifyTenants({ db: env.db, migrator: env.admin, migrations: env.catalog.filter((m) => m.version <= 1) });
const privs = async (schema: string, table: string) =>
  (await sql<{ g: string; p: string }>`SELECT GRANTEE AS g, PRIVILEGE_TYPE AS p FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = ${schema} AND TABLE_NAME = ${table} ORDER BY g, p`.execute(root)).rows.map((r) => `${r.g}:${r.p}`);

describe('verificação diária', () => {
  it('tudo em ordem: nenhum desvio', async () => {
    expect(await verify()).toEqual([]);
  });

  it('grant revogado à mão → desvio registrado e corrigido; grant a mais → revogado', async () => {
    const a = schemaNameFor(ids[0] as string);
    await sql.raw(`REVOKE UPDATE ON \`${a}\`.\`catalog_service\` FROM 'r_catalog'`).execute(root);
    await sql.raw(`GRANT SELECT ON \`${a}\`.\`catalog_category\` TO 'r_intruso'`).execute(root);
    const drifts = await verify();
    expect(drifts.map((d: Drift) => [d.tenantId, d.kind, d.detail, d.fixed])).toEqual([
      [ids[0], 'grant', "catalog_category: SELECT sobrando para 'r_intruso'@'%'", true],
      [ids[0], 'grant', "catalog_service: faltava UPDATE para 'r_catalog'@'%'", true],
    ]);
    expect(await privs(a, 'catalog_service')).toEqual(["'r_catalog'@'%':DELETE", "'r_catalog'@'%':INSERT", "'r_catalog'@'%':SELECT", "'r_catalog'@'%':UPDATE"]);
    expect(await privs(a, 'catalog_category')).not.toContain("'r_intruso'@'%':SELECT");
    // append-only continua só com INSERT/SELECT
    expect(await privs(a, 'catalog_price_history')).toEqual(["'r_catalog'@'%':INSERT", "'r_catalog'@'%':SELECT"]);
    expect(await verify()).toEqual([]);
  });

  it('registro de versão diferente do schema → corrigido pelo _migrations', async () => {
    await env.db.updateTable('tenancy_tenant_domain_version').set({ version: 7 }).where('tenant_id', '=', uuidToBin(ids[1] as string)).execute();
    const drifts = await verify();
    expect(drifts).toEqual([{ tenantId: ids[1], kind: 'version', detail: 'catalog: registro v7, schema v1', fixed: true }]);
    expect(await env.versionOf(ids[1] as string)).toBe(1);
  });

  it('estrutura diferente da versão registrada → desvio registrado, sem correção automática', async () => {
    const b = schemaNameFor(ids[1] as string);
    await sql.raw(`ALTER TABLE \`${b}\`.\`catalog_category\` ADD COLUMN gambiarra INT NULL`).execute(root);
    const drifts = await verify();
    expect(drifts).toEqual([{ tenantId: ids[1], kind: 'structure', detail: 'catalog v1: catalog_category', fixed: false }]);
    await sql.raw(`ALTER TABLE \`${b}\`.\`catalog_category\` DROP COLUMN gambiarra`).execute(root);
  });

  it('koovela_migrator não-root com SELECT em mysql.tables_priv verifica e repara grants sem falsos desvios', async () => {
    await sql`CREATE USER IF NOT EXISTS 'koovela_migrator_test'@'%' IDENTIFIED BY 'test-pass-123'`.execute(root);
    await sql.raw("GRANT ALL PRIVILEGES ON `t\\_%`.* TO 'koovela_migrator_test'@'%' WITH GRANT OPTION").execute(root);
    await sql.raw("GRANT ALL PRIVILEGES ON `r\\_%`.* TO 'koovela_migrator_test'@'%' WITH GRANT OPTION").execute(root);
    await sql.raw("GRANT ALL PRIVILEGES ON `o\\_%`.* TO 'koovela_migrator_test'@'%' WITH GRANT OPTION").execute(root);
    await sql.raw("GRANT ALL PRIVILEGES ON `koovela\\_%`.* TO 'koovela_migrator_test'@'%' WITH GRANT OPTION").execute(root);
    await sql.raw("GRANT CREATE USER, CREATE ROLE, DROP ROLE ON *.* TO 'koovela_migrator_test'@'%'").execute(root);
    await sql.raw("GRANT ROLE_ADMIN ON *.* TO 'koovela_migrator_test'@'%'").execute(root);
    await sql.raw("GRANT SELECT ON mysql.tables_priv TO 'koovela_migrator_test'@'%'").execute(root);
    const migratorAccess = { ...env.admin, user: 'koovela_migrator_test', password: 'test-pass-123' };
    const run = () => verifyTenants({ db: env.db, migrator: migratorAccess, migrations: env.catalog.filter((m) => m.version <= 1) });
    expect(await run()).toEqual([]);

    const a = schemaNameFor(ids[0] as string);
    await sql.raw(`REVOKE UPDATE ON \`${a}\`.\`catalog_service\` FROM 'r_catalog'`).execute(root);
    expect((await run()).map((d) => [d.tenantId, d.kind, d.detail, d.fixed])).toEqual([
      [ids[0], 'grant', "catalog_service: faltava UPDATE para 'r_catalog'@'%'", true],
    ]);
    expect(await run()).toEqual([]);
  });
});

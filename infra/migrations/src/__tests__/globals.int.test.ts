import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import {
  applyPending,
  db,
  loadAllMigrations,
  migrateGlobals,
  migrateTarget,
  provisionDomain,
  revertMigrations,
  rollbackLast,
  schemaFor,
  type DbAccess,
  type LoadedMigration,
  type Phase,
  type Space,
} from '../index.ts';

/**
 * T064 — espaços globais (REQ-TEN-005; research R1; data-model.md `global_space`): ambiente vazio →
 * `koovela_platform`, `koovela_identity` e `koovela_projections` com dono e versão registrados;
 * repetir é idempotente; migração global segue as mesmas regras de forma e reversão.
 */
const SERVICES = fileURLToPath(new URL('../../../../services/', import.meta.url));
const DOMAINS = ['gateway', 'platform', 'tenancy', 'identity', 'scheduling'];

let mysql: StartedMySqlContainer;
let access: DbAccess;
let root: Kysely<unknown>;
let repo: LoadedMigration[];

beforeAll(async () => {
  mysql = await startMysql();
  access = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  root = db(access);
  repo = await loadAllMigrations(SERVICES);
});
afterAll(async () => {
  await root?.destroy();
  await mysql?.stop();
});

const registry = async () =>
  (await sql<{ name: string; owner_domain: string; version: number }>`SELECT name, owner_domain, version FROM koovela_platform.tenancy_global_space ORDER BY name`.execute(root)).rows.map((r) => ({ ...r, version: Number(r.version) }));

function mem(o: { domain: string; space: Space; version: number; name: string; phase?: Phase; up: string; down: string }): LoadedMigration {
  const name = `${String(o.version).padStart(4, '0')}_${o.name}`;
  return {
    domain: o.domain,
    version: o.version,
    name,
    file: `(memória)/${name}.ts`,
    phase: o.phase ?? 'expand',
    space: o.space,
    checksum: Buffer.from(name.padEnd(32, '_').slice(0, 32)).toString('hex'),
    appendOnly: [],
    up: async (k) => void (await sql.raw(o.up).execute(k)),
    down: async (k) => void (await sql.raw(o.down).execute(k)),
  };
}

describe('espaços globais', () => {
  it('ambiente da 001 → adota o histórico antigo do platform sem reaplicar e cria os três espaços', async () => {
    // A 001 migrou o platform com o executor antigo (kysely_migration).
    await provisionDomain(root, 'platform', 'svc_platform', 'pp');
    expect((await migrateTarget(access, { domain: 'platform', schema: schemaFor('platform'), dir: `${SERVICES}platform/migrations` })).error).toBeUndefined();

    const out = await migrateGlobals(access, repo, { domains: DOMAINS });
    const platform = out.find((r) => r.name === 'koovela_platform');
    expect(platform?.adopted).toEqual(['platform/0001_pings_and_outbox', 'platform/0002_incidents']);
    expect(platform?.applied.map((a) => `${a.domain}/${a.name}`)).toEqual(['backoffice/0001_audit_flags', 'notification/0001_platform', 'tenancy/0001_platform_registry', 'backoffice/0002_tenant_projection', 'catalog/0002_suggestions', 'engagement/0002_globals', 'notification/0002_identity', 'payments/0002_saved_card', 'tenancy/0002_migration_result_from_version', 'backoffice/0003_flag_env_dev_expand', 'payments/0003_platform', 'tenancy/0003_ops_action_idempotency', 'backoffice/0004_flag_env_dev_migrate', 'engagement/0004_rating_summary', 'tenancy/0005_business_globals', 'engagement/0007_moderation_globals', 'payments/0007_saved_cards_and_attempts', 'engagement/0009_moderation_terms_seed', 'engagement/0011_care_consent_globals', 'payments/0013_saved_card_consumer_ref', 'scheduling/0013_waitlist_consumer_index', 'scheduling/0017_offer_optin_index', 'scheduling/0019_idle_platform_limits', 'payments/0023_migrate_saved_card_consumer_ref', 'scheduling/0025_policy_fee_forms']);
    const schemas = (await sql<{ s: string }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 'koovela\\_%' ORDER BY s`.execute(root)).rows.map((r) => r.s);
    expect(schemas).toEqual(expect.arrayContaining(['koovela_identity', 'koovela_platform', 'koovela_projections']));
    expect(await registry()).toEqual([
      { name: 'koovela_identity', owner_domain: 'identity', version: 3 },
      { name: 'koovela_platform', owner_domain: 'shared', version: 27 },
      // tenancy/0004_business_slug_projection (spec 003) + scheduling/0002_person_occupancy_index (spec 008) + scheduling/0004_consumer_appointments_index (spec 009).
      { name: 'koovela_projections', owner_domain: 'shared', version: 3 },
    ]);
    // O gateway só lê a projeção de slug; o dono (tenancy) escreve.
    const slugPriv = await sql<{ g: string; p: string }>`SELECT GRANTEE AS g, PRIVILEGE_TYPE AS p FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = 'koovela_projections' AND TABLE_NAME = 'tenancy_business_slug' ORDER BY g, p`.execute(root);
    expect(slugPriv.rows.filter((r) => r.g === "'r_gateway'@'%'").map((r) => r.p)).toEqual(['SELECT']);
    expect(slugPriv.rows.filter((r) => r.g === "'r_tenancy'@'%'").map((r) => r.p)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
  });

  it('repetir não aplica nada nem muda a versão', async () => {
    const out = await migrateGlobals(access, repo, { domains: DOMAINS });
    expect(out.flatMap((r) => [...r.applied, ...r.adopted])).toEqual([]);
    expect((await registry()).map((r) => r.version)).toEqual([3, 27, 3]);
  });

  it('migração global: dono por prefixo, grant por tabela e versão no registro', async () => {
    const proj = mem({ domain: 'scheduling', space: 'koovela_projections', version: 9, name: 'extra_index', up: 'CREATE TABLE scheduling_extra_index (id BINARY(16) PRIMARY KEY)', down: 'DROP TABLE scheduling_extra_index' });
    const ident = mem({ domain: 'identity', space: 'koovela_identity', version: 9, name: 'accounts', up: 'CREATE TABLE identity_account (id BINARY(16) PRIMARY KEY)', down: 'DROP TABLE identity_account' });
    const out = await migrateGlobals(access, [...repo, proj, ident], { domains: DOMAINS });
    expect(out.map((r) => `${r.name}:${r.applied.map((a) => a.name).join(',')}`)).toEqual(['koovela_platform:', 'koovela_identity:0009_accounts', 'koovela_projections:0009_extra_index']);
    expect((await registry()).map((r) => r.version)).toEqual([4, 27, 4]);
    const tablePriv = await sql<{ g: string }>`SELECT GRANTEE AS g FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = 'koovela_projections' AND TABLE_NAME = 'scheduling_extra_index' AND PRIVILEGE_TYPE = 'UPDATE'`.execute(root);
    expect(tablePriv.rows.map((r) => r.g)).toEqual(["'r_scheduling'@'%'"]);
    // koovela_identity: dono único, mas grant por tabela (para respeitar as append-only)
    const identityPriv = await sql<{ g: string }>`SELECT GRANTEE AS g FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = 'koovela_identity' AND TABLE_NAME = 'identity_account' AND PRIVILEGE_TYPE = 'DELETE'`.execute(root);
    expect(identityPriv.rows.map((r) => r.g)).toEqual(["'r_identity'@'%'"]);
    const schemaPriv = await sql<{ g: string }>`SELECT GRANTEE AS g FROM information_schema.SCHEMA_PRIVILEGES WHERE TABLE_SCHEMA = 'koovela_identity'`.execute(root);
    expect(schemaPriv.rows).toEqual([]);

    // mesma reversão dos tenants: down em ordem, e a versão volta
    expect((await rollbackLast(access, 'koovela_projections', 'scheduling', [...repo, proj]))?.name).toBe('0009_extra_index');
    await migrateGlobals(access, [...repo, ident], { domains: DOMAINS });
    expect((await registry()).map((r) => r.version)).toEqual([4, 27, 3]);
  });

  it('mesmas regras de forma: DDL sem algoritmo online, espaço de dono único e down de contract são recusados', async () => {
    const bad = mem({ domain: 'tenancy', space: 'koovela_platform', version: 99, name: 'blocking', up: 'ALTER TABLE tenancy_tenant ADD COLUMN x INT NULL', down: 'ALTER TABLE tenancy_tenant DROP COLUMN x, ALGORITHM=INSTANT' });
    await expect(migrateGlobals(access, [...repo, bad], { domains: DOMAINS })).rejects.toMatchObject({ code: 'migration_rejected' });
    const intruder = mem({ domain: 'scheduling', space: 'koovela_identity', version: 1, name: 'x', up: 'CREATE TABLE scheduling_x (id INT PRIMARY KEY)', down: 'DROP TABLE scheduling_x' });
    await expect(migrateGlobals(access, [...repo, intruder], { domains: DOMAINS })).rejects.toMatchObject({ code: 'migration_invalid_space' });

    const contract = mem({ domain: 'tenancy', space: 'koovela_platform', version: 99, name: 'drop_reason', phase: 'contract', up: 'ALTER TABLE tenancy_tenant DROP COLUMN state_reason, ALGORITHM=INSTANT', down: 'ALTER TABLE tenancy_tenant ADD COLUMN state_reason VARCHAR(64) NULL, ALGORITHM=INSTANT' });
    await applyPending(access, 'koovela_platform', [...repo.filter((m) => m.space === 'koovela_platform'), contract]);
    await expect(revertMigrations(access, 'koovela_platform', [contract], [...repo, contract])).rejects.toMatchObject({ code: 'migration_contract_rollback_forbidden' });
  });
});

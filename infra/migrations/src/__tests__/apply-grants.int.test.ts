import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { applyPending, applyTableGrants, db, ensureDomainUser, loadDomainMigrations, migrateTarget, provisionDomain, rollbackLast, schemaFor } from '../index.ts';

// Spec 002, checkpoint da Fase 2: T017 (aplicação com _migrations), T019 (registro em
// koovela_platform) e T020 (grants por tabela, REQ-TEN-004) contra MySQL real (REQ-TEN-061).
const SERVICES = fileURLToPath(new URL('../../../../services/', import.meta.url));
const DOMAINS = ['gateway', 'platform', 'tenancy'];
const TENANT = Buffer.from('0190f0a12b3c7d4e8f506a7b8c9d0e1f', 'hex');

let mysql: StartedMySqlContainer;
let admin: { host: string; port: number; user: string; password: string };
beforeAll(async () => {
  mysql = await startMysql();
  admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
});
afterAll(async () => {
  await mysql?.stop();
});

const as = (user: string, password: string): Kysely<unknown> => db({ ...admin, user, password }, 'koovela_platform');
async function denied(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return /denied/i.test(String(e));
  }
}

describe('executor da 002 em koovela_platform compartilhado', () => {
  it('aplica o registro do tenancy, registra em _migrations e separa as tabelas por dono', async () => {
    const root = db(admin);
    // 001: domínio platform no mesmo schema (caminho do executor da 001).
    await provisionDomain(root, 'platform', 'svc_platform', 'pp');
    expect((await migrateTarget(admin, { domain: 'platform', schema: schemaFor('platform'), dir: `${SERVICES}platform/migrations` })).error).toBeUndefined();

    // 002: tenancy pelo executor novo, no espaço declarado pela migração.
    await ensureDomainUser(root, 'tenancy', 'svc_tenancy', 'pt');
    const migrations = (await loadDomainMigrations(SERVICES, 'tenancy')).filter((m) => m.space === 'koovela_platform');
    expect(migrations.map((m) => m.name)).toEqual(['0001_platform_registry', '0002_migration_result_from_version', '0003_ops_action_idempotency', '0005_business_globals']);
    const applied = await applyPending(admin, 'koovela_platform', migrations);
    expect(applied.map((m) => `${m.domain}:${m.version}:${m.phase}`)).toEqual(['tenancy:1:expand', 'tenancy:2:expand', 'tenancy:3:expand', 'tenancy:5:expand']);
    expect(await applyPending(admin, 'koovela_platform', migrations)).toEqual([]);
    await applyTableGrants(root, 'koovela_platform', { domains: DOMAINS, appendOnly: new Set(migrations.flatMap((m) => m.appendOnly)) });

    const hist = await sql<{ domain: string; version: number; checksum: string }>`SELECT domain, version, checksum FROM koovela_platform._migrations`.execute(root);
    expect(hist.rows).toEqual(migrations.map((m) => ({ domain: 'tenancy', version: m.version, checksum: m.checksum })));

    const tenancy = as('svc_tenancy', 'pt');
    const platform = as('svc_platform', 'pp');
    try {
      // dono escreve nas próprias tabelas
      await sql`INSERT INTO tenancy_tenant (tenant_id, schema_name, state) VALUES (${TENANT}, 't_0190f0a12b3c7d4e8f506a7b8c9d0e1f', 'provisioning')`.execute(tenancy);
      await sql`INSERT INTO tenancy_ops_action_log (action_id, actor_id, action, justification, ip, request_id, occurred_at)
                VALUES (${TENANT}, 'sre-1', 'provision', 'teste', '10.0.0.1', 'r1', NOW(6))`.execute(tenancy);
      // append-only: sem UPDATE nem DELETE (REQ-TEN-051)
      expect(await denied(sql`UPDATE tenancy_ops_action_log SET justification = 'x'`.execute(tenancy))).toBe(true);
      expect(await denied(sql`DELETE FROM tenancy_tenant_state_transition`.execute(tenancy))).toBe(true);
      // CHECK de data-model.md `tenant.state`
      await expect(sql`UPDATE tenancy_tenant SET state = 'deleted'`.execute(tenancy)).rejects.toThrow(/check/i);
      // um domínio não alcança as tabelas do outro, no mesmo schema (CONST VII)
      expect(await denied(sql`SELECT * FROM tenancy_tenant`.execute(platform))).toBe(true);
      expect(await denied(sql`SELECT * FROM platform_pings`.execute(tenancy))).toBe(true);
      await sql`SELECT * FROM platform_pings`.execute(platform);
      // nenhum domínio tem DDL
      expect(await denied(sql`DROP TABLE tenancy_tenant`.execute(tenancy))).toBe(true);
    } finally {
      await tenancy.destroy();
      await platform.destroy();
    }

    // uma `running` por ambiente (data-model.md `migration_run.status`)
    const run = (id: string) => sql`INSERT INTO koovela_platform.tenancy_migration_run
      (run_id, environment, kind, target, canary_size, status, started_by, started_at, heartbeat_at)
      VALUES (${Buffer.from(id.repeat(32), 'hex')}, 'test', 'apply', '{}', 1, 'running', 'sre-1', NOW(6), NOW(6))`;
    await run('a').execute(root);
    await expect(run('b').execute(root)).rejects.toThrow(/duplicate/i);

    // reversível (REQ-TEN-031)
    await sql`DELETE FROM koovela_platform.tenancy_migration_run`.execute(root);
    await sql`DELETE FROM koovela_platform.tenancy_ops_action_log`.execute(root);
    await sql`DELETE FROM koovela_platform.tenancy_tenant`.execute(root);
    // em ordem inversa: 0005, 0003 e 0002 e depois a 0001 (tabelas)
    expect((await rollbackLast(admin, 'koovela_platform', 'tenancy', migrations))?.version).toBe(5);
    expect((await rollbackLast(admin, 'koovela_platform', 'tenancy', migrations))?.version).toBe(3);
    expect((await rollbackLast(admin, 'koovela_platform', 'tenancy', migrations))?.version).toBe(2);
    expect((await rollbackLast(admin, 'koovela_platform', 'tenancy', migrations))?.version).toBe(1);
    const left = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'koovela_platform' AND TABLE_NAME LIKE 'tenancy\\_%'`.execute(root);
    expect(Number(left.rows[0]?.n)).toBe(0);
    await root.destroy();
  });
});

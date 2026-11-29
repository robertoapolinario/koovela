import { fileURLToPath } from 'node:url';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db as migratorDb } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import { GenericContainer, Wait } from 'testcontainers';
import type { StartedMySqlContainer } from '@koovela/testing/containers';
import { startMigrationEnv, type MigrationEnv } from '../migration-runs/__tests__/migration-env.ts';
import { runMigrations } from '../migration-runs/orchestrator.ts';
import { cleanupRestores } from './cleanup.ts';
import { mysqlToolsEngine, type Exec, type MysqlEndpoint, type SnapshotPoint, type SnapshotSource } from './engine.ts';
import { requestRestore, runRestore } from './restore.ts';
import { approveRestore } from './swap.ts';
import { readAuditOutbox } from '@koovela/platform-audit';
import { actorUuid } from '../audit.ts';

/**
 * T075 — restauração de um tenant (REQ-TEN-013/055; research R10), com as ferramentas reais do MySQL:
 * dump do tenant com o ponto do binlog + binlog reaplicado até o instante, num MySQL temporário →
 * `r_<hex32>_<ts>` no principal; outros tenants intocados; troca sem `approved_by` recusada; limpeza
 * só de `r_*`/`o_*`, nunca `t_*`.
 */
let env: MigrationEnv;
let temp: Awaited<ReturnType<GenericContainer['start']>>;
let ids: string[];
let root: Kysely<unknown>;

/** `Exec` dentro de um contêiner (o host de dados em produção). */
const containerExec =
  (c: Pick<StartedMySqlContainer, 'exec' | 'copyContentToContainer'>): Exec =>
  async (command, opts = {}) => {
    let cmd = command;
    if (opts.stdin) {
      const file = `/tmp/in-${newId()}`;
      await c.copyContentToContainer([{ content: opts.stdin, target: file }]);
      cmd = `${command} < ${file}`;
    }
    const r = await c.exec(['sh', '-c', cmd], { env: { ...opts.env } });
    if (r.exitCode !== 0) throw Object.assign(new Error(`comando falhou: ${r.stderr.slice(0, 300)}`), { code: 'restore_command_failed' });
    return Buffer.from(r.stdout, 'utf8');
  };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const names = async (schema: string) => (await sql<{ name: string }>`SELECT name FROM ${sql.id(schema, 'catalog_category')} ORDER BY name`.execute(root)).rows.map((r) => r.name);
const insert = (schema: string, name: string) => sql`INSERT INTO ${sql.id(schema, 'catalog_category')} (id, name) VALUES (${uuidToBin(newId())}, ${name})`.execute(root);
const schemas = async () => (await sql<{ s: string }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME REGEXP '^[tro]_' ORDER BY s`.execute(root)).rows.map((r) => r.s);

beforeAll(async () => {
  env = await startMigrationEnv();
  // MySQL temporário com o mysqlbinlog (infra/host/restore/Dockerfile), como no host de dados.
  const image = await GenericContainer.fromDockerfile(fileURLToPath(new URL('../../../../infra/host/restore/', import.meta.url))).build('koovela-restore-tools:test', { deleteOnExit: false });
  temp = await image
    .withEnvironment({ MYSQL_ROOT_PASSWORD: 'test-root' })
    .withCommand(['--default-time-zone=+00:00'])
    .withWaitStrategy(Wait.forLogMessage(/ready for connections.*port: 3306/))
    .start();
  ids = await env.seed(2);
  root = migratorDb(env.admin);
});
afterAll(async () => {
  await root?.destroy();
  await temp?.stop();
  await env?.stop();
});

describe('restauração de um tenant', () => {
  let snapshot: { dump: Buffer } & SnapshotPoint;
  let point: Date;
  let restoreId: string;
  let target: string;

  it('restaura num espaço separado até o instante, sem tocar no espaço em uso nem nos outros tenants', async () => {
    const [a, b] = ids.map(schemaNameFor) as [string, string];
    await insert(a, 'antes do snapshot');
    // Snapshot do dia: dump do schema do tenant com o ponto do binlog (o backup da 001 faz o mesmo com o MySQL Shell).
    const dump = await containerExec(env.mysql)(`mysqldump -uroot --single-transaction --source-data=2 --hex-blob --set-gtid-purged=OFF ${a}`, { env: { MYSQL_PWD: 'test-root' } });
    const pos = /SOURCE_LOG_FILE='([^']+)', SOURCE_LOG_POS=(\d+)/.exec(dump.toString('utf8'));
    snapshot = { dump, binlogFile: pos?.[1] as string, binlogPosition: Number(pos?.[2]), versions: { catalog: await env.versionOf(ids[0] as string) } };

    await insert(a, 'depois do snapshot');
    await insert(b, 'do outro tenant');
    await sleep(1100);
    point = new Date();
    await sleep(1100);
    // O acidente, depois do instante: apaga tudo de A e escreve algo novo.
    await sql`DELETE FROM ${sql.id(a, 'catalog_category')}`.execute(root);
    await insert(a, 'depois do instante');
    // Uma migração depois do instante (v2): o espaço restaurado nasce na v1 e precisa ser trazido à v2.
    expect((await runMigrations(env.deps())).status).toBe('completed');

    const source: SnapshotSource = {
      async load(t: MysqlEndpoint, schema: string) {
        await t.exec(`mysql ${t.clientArgs} -e "CREATE DATABASE ${schema}"`, { env: { MYSQL_PWD: t.password } });
        await t.exec(`mysql ${t.clientArgs} ${schema}`, { stdin: snapshot.dump, env: { MYSQL_PWD: t.password } });
        return snapshot;
      },
    };
    const engine = mysqlToolsEngine({
      source,
      temp: { exec: containerExec(temp), clientArgs: '-uroot', password: 'test-root' },
      main: { exec: containerExec(env.mysql), clientArgs: '-uroot', password: 'test-root' },
      binlogs: { host: env.mysql.getIpAddress(env.mysql.getNetworkNames()[0] as string), port: 3306, user: 'root', password: 'test-root' },
    });
    const req = await requestRestore(env.db, { tenantId: ids[0] as string, point });
    restoreId = req.restore_id;
    target = req.temp_schema;
    expect(target).toMatch(/^r_[0-9a-f]{32}_\d+$/);
    expect(req.status).toBe('restoring');

    const done = await runRestore({ db: env.db, engine, migrator: env.admin, migrations: env.catalog }, restoreId);
    expect(done.status).toBe('ready_for_review');
    expect(await names(target)).toEqual(['antes do snapshot', 'depois do snapshot']);
    expect(await env.columnsOf(ids[0] as string, 'catalog_service')).toContain('note'); // o espaço em uso, na v2
    const restoredCols = (await sql<{ c: string }>`SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${target} AND TABLE_NAME = 'catalog_service'`.execute(root)).rows.map((r) => r.c);
    expect(restoredCols).toContain('note'); // migração que faltava aplicada no restaurado
    // espaço em uso e outro tenant intocados
    expect(await names(a)).toEqual(['depois do instante']);
    expect(await names(b)).toEqual(['do outro tenant']);
    expect(await schemas()).toEqual([schemaNameFor(ids[0] as string), schemaNameFor(ids[1] as string), target].sort());
  });

  it('troca sem approved_by é recusada; com aprovação, troca atômica, grants e tenant ativo', async () => {
    const approve = (approvedBy: string) =>
      approveRestore({ db: env.db, migrator: env.admin, migrations: env.catalog }, { restoreId, approvedBy, justification: 'teste de restauração do tenant', ip: '10.0.0.9', requestId: newId(), correlationId: newId() });
    await expect(approve('')).rejects.toMatchObject({ code: 'tenancy.restore_approval_required' });
    expect((await env.db.selectFrom('tenancy_tenant_restore').select('status').where('restore_id', '=', uuidToBin(restoreId)).executeTakeFirstOrThrow()).status).toBe('ready_for_review');

    const swapped = await approve('sre-rafael');
    expect(swapped).toMatchObject({ status: 'swapped', approved_by: 'sre-rafael' });
    const live = schemaNameFor(ids[0] as string);
    expect(await names(live)).toEqual(['antes do snapshot', 'depois do snapshot']);
    expect(await env.stateOf(ids[0] as string)).toEqual({ state: 'active', state_reason: null });
    expect(await env.versionOf(ids[0] as string)).toBe(2);
    const old = (await schemas()).find((s) => s.startsWith('o_')) as string;
    expect(await names(old)).toEqual(['depois do instante']);
    const grants = await sql<{ g: string }>`SELECT DISTINCT GRANTEE AS g FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = ${live} AND TABLE_NAME = 'catalog_category'`.execute(root);
    expect(grants.rows.map((r) => r.g)).toEqual(["'r_catalog'@'%'"]);
    // Spec 004 (T018): a aprovação vai para a trilha de auditoria pelo outbox do tenancy.
    const log = (await readAuditOutbox(env.db, 'tenancy')).filter((r) => r.details?.operation === 'restore_approve');
    expect(log.map((r) => ({ action: r.action, actor: r.actor.id }))).toEqual([{ action: 'ops.tenancy.action', actor: actorUuid('sre-rafael') }]);
    await expect(approve('sre-rafael')).rejects.toMatchObject({ code: 'tenancy.restore_not_ready' });
  });

  it('limpeza: só depois do prazo, e só r_* e o_*; nunca t_*', async () => {
    expect(await cleanupRestores(env.db, env.admin, new Date())).toEqual([]);
    const dropped = await cleanupRestores(env.db, env.admin, new Date(Date.now() + 8 * 86_400_000));
    expect(dropped).toHaveLength(2);
    expect(dropped.every((s) => /^[ro]_/.test(s))).toBe(true);
    expect(await schemas()).toEqual(ids.map(schemaNameFor).sort());
    expect(await cleanupRestores(env.db, env.admin, new Date(Date.now() + 9 * 86_400_000))).toEqual([]);
  });
});

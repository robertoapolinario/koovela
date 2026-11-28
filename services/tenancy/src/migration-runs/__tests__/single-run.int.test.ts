import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { runMigrations } from '../orchestrator.ts';
import { reprocessRun } from '../reprocess.ts';
import { rollbackRun } from '../rollback.ts';
import { columnMigration, runRow, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// T038 — uma execução por ambiente (REQ-TEN-035; quickstart §3): uma segunda execução durante a
// primeira é recusada com tenancy.migration_run_in_progress.
let env: MigrationEnv;

beforeAll(async () => {
  env = await startMigrationEnv();
  await env.seed(3);
});
afterAll(async () => env?.stop());

describe('trava por ambiente', () => {
  it('segunda execução durante a primeira → tenancy.migration_run_in_progress (apply, reprocess e rollback)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const started = new Promise<void>((r) => (entered = r));
    const first = runMigrations(env.deps({ fault: async () => { entered(); await gate; } }));
    await started;
    const refused = { code: 'tenancy.migration_run_in_progress', status: 409 };
    await expect(runMigrations(env.deps())).rejects.toMatchObject(refused);
    await expect(reprocessRun(env.deps(), newId())).rejects.toMatchObject(refused);
    await expect(rollbackRun(env.deps(), newId())).rejects.toMatchObject(refused);
    // Outro ambiente tem a própria trava.
    const other = await runMigrations(env.deps({ environment: 'other', migrations: [] }));
    expect(other.status).toBe('completed');
    release();
    expect((await first).status).toBe('completed');
    expect(await env.db.selectFrom('tenancy_migration_run').select('run_id').where('environment', '=', 'test').execute()).toHaveLength(1);
  });

  it('linha running de uma execução que morreu (trava livre) é fechada como failed e não bloqueia', async () => {
    const dead = newId();
    const past = new Date(Date.now() - 3_600_000);
    await env.db
      .insertInto('tenancy_migration_run')
      .values({ run_id: uuidToBin(dead), environment: 'test', kind: 'apply', target: '{}', canary_size: 1, status: 'running', succeeded: 0, failed: 0, pending: 3, started_by: 'test', started_at: past, heartbeat_at: past })
      .execute();
    const run = await runMigrations(env.deps({ migrations: [...env.catalog, columnMigration(3, 'extra')] }));
    expect(run.status).toBe('completed');
    expect(await runRow(env, dead)).toMatchObject({ status: 'failed' });
  });
});

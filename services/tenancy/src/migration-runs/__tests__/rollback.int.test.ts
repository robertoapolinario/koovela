import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planMigrations, runMigrations } from '../orchestrator.ts';
import { reprocessRun } from '../reprocess.ts';
import { rollbackRun } from '../rollback.ts';
import { InjectedMigrationFailure } from '../tenant-result.ts';
import { columnMigration, resultsOf, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// T039 — rollback (REQ-TEN-031/036; quickstart §3): reverte em ordem inversa; rollback de
// `contract` aplicada é recusado; `contract` com algum tenant fora da versão nova é recusada.
let env: MigrationEnv;
let ids: string[];
const trace: string[] = [];
const x3 = columnMigration(3, 'x3', 'expand', 'add', trace);
const x4 = columnMigration(4, 'x4', 'expand', 'add', trace);
const drop5 = columnMigration(5, 'x3', 'contract', 'drop');

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(3);
});
afterAll(async () => env?.stop());

describe('rollback e portão da fase contract', () => {
  it('contract com tenant fora da versão nova → tenancy.contract_gate_blocked, sem execução', async () => {
    const migrations = [...env.catalog, x3, x4, drop5];
    // Os tenants estão na v1: a contract v5 exige todos na v4 antes.
    expect((await planMigrations(env.deps({ migrations }))).contractBlocks).toEqual([{ domain: 'catalog', version: 5, name: '0005_drop_x3', behind: 3 }]);
    await expect(runMigrations(env.deps({ migrations }))).rejects.toMatchObject({ code: 'tenancy.contract_gate_blocked', status: 409 });
    expect(await env.db.selectFrom('tenancy_migration_run').select('run_id').execute()).toHaveLength(0);
    for (const id of ids) expect(await env.versionOf(id)).toBe(1);
  });

  it('reverte a execução em ordem inversa (v4 → v3 → v2) e volta o registro à versão de partida', async () => {
    const run = await runMigrations(env.deps({ migrations: [...env.catalog, x3, x4] }));
    expect(run.status).toBe('completed');
    for (const id of ids) expect(await env.columnsOf(id, 'catalog_service')).toEqual(expect.arrayContaining(['note', 'x3', 'x4']));

    // A verificação estática da aplicação também roda os `down` (só captura SQL): zera antes.
    trace.length = 0;
    const back = await rollbackRun(env.deps({ migrations: [...env.catalog, x3, x4], parallelism: 1 }), run.run_id);
    expect(back).toMatchObject({ kind: 'rollback', status: 'completed', target: { catalog: 1 }, succeeded: 3, failed: 0 });
    // Em cada tenant, x4 antes de x3 (a v2 `note` é de arquivo, sem rastro).
    expect(trace).toEqual(['4', '3', '4', '3', '4', '3']);
    for (const id of ids) {
      expect(await env.versionOf(id)).toBe(1);
      expect(await env.columnsOf(id, 'catalog_service')).toEqual(['id', 'category_id', 'price_cents']);
    }
    expect((await resultsOf(env, back.run_id)).map((r) => [r.result, r.from_version, r.version])).toEqual(Array(3).fill(['succeeded', 4, 1]));
  });

  it('inclui o que os reprocessamentos da execução aplicaram', async () => {
    const failing = ids[2] as string;
    const run = await runMigrations(env.deps({ fault: (id) => void (id === failing && (() => { throw new InjectedMigrationFailure(); })()) }));
    expect(run.status).toBe('completed_with_failures');
    expect((await reprocessRun(env.deps(), run.run_id)).status).toBe('completed');
    for (const id of ids) expect(await env.versionOf(id)).toBe(2);
    const back = await rollbackRun(env.deps(), run.run_id);
    expect(back).toMatchObject({ status: 'completed', succeeded: 3 });
    for (const id of ids) expect(await env.versionOf(id)).toBe(1);
  });

  it('só a última execução de aplicação pode ser revertida', async () => {
    const a = await runMigrations(env.deps());
    const b = await runMigrations(env.deps({ migrations: [...env.catalog, x3, x4] }));
    expect([a.status, b.status]).toEqual(['completed', 'completed']);
    await expect(rollbackRun(env.deps({ migrations: [...env.catalog, x3, x4] }), a.run_id)).rejects.toMatchObject({ code: 'tenancy.migration_rollback_not_latest', status: 409 });
    for (const id of ids) expect(await env.versionOf(id)).toBe(4);
  });

  it('contract com 100% na versão nova roda; o rollback dela é recusado sem tocar nos schemas', async () => {
    const migrations = [...env.catalog, x3, x4, drop5];
    expect((await planMigrations(env.deps({ migrations }))).contractBlocks).toEqual([]);
    const run = await runMigrations(env.deps({ migrations }));
    expect(run.status).toBe('completed');
    for (const id of ids) expect(await env.columnsOf(id, 'catalog_service')).not.toContain('x3');
    await expect(rollbackRun(env.deps({ migrations }), run.run_id)).rejects.toMatchObject({ code: 'tenancy.contract_rollback_forbidden', status: 409 });
    for (const id of ids) {
      expect(await env.versionOf(id)).toBe(5);
      expect(await env.columnsOf(id, 'catalog_service')).not.toContain('x3');
    }
  });

  it('execução desconhecida → tenancy.migration_run_not_found', async () => {
    await expect(rollbackRun(env.deps(), '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f')).rejects.toMatchObject({ code: 'tenancy.migration_run_not_found', status: 404 });
  });
});

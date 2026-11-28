import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schemaNameFor } from '@koovela/platform-tenancy';
import { runMigrations } from '../orchestrator.ts';
import { reprocessRun } from '../reprocess.ts';
import { InjectedMigrationFailure } from '../tenant-result.ts';
import { memMigration, resultsOf, runRow, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// T037 — falha isolada (REQ-TEN-033, SC-003; quickstart §3): o tenant injetado fica
// migration_pending com o erro em migration_tenant_result sem valores de linha; os outros 49
// migram; o reprocessamento migra só o pendente.
let env: MigrationEnv;
let ids: string[];

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(50);
});
afterAll(async () => env?.stop());

describe('falha isolada em um de 50 tenants', () => {
  let firstRun: string;
  let injected: string;

  it('o tenant injetado fica migration_pending e os outros 49 migram', async () => {
    injected = ids[37] as string;
    const run = await runMigrations(env.deps({ fault: (id) => void (id === injected && (() => { throw new InjectedMigrationFailure(); })()) }));
    firstRun = run.run_id;
    expect(run).toMatchObject({ status: 'completed_with_failures', succeeded: 49, failed: 1, pending: 0 });
    expect(run.canary).not.toContain(injected);
    expect(await env.stateOf(injected)).toEqual({ state: 'migration_pending', state_reason: 'migration_failed' });
    expect(await env.versionOf(injected)).toBe(1);
    for (const id of ids.filter((x) => x !== injected)) {
      expect(await env.versionOf(id)).toBe(2);
      expect((await env.stateOf(id)).state).toBe('active');
    }
    const failed = (await resultsOf(env, run.run_id)).filter((r) => r.result === 'failed');
    expect(failed).toEqual([expect.objectContaining({ tenant_id: injected, domain: 'catalog', version: 2, from_version: 1, error_code: 'migration_injected_failure', error_detail: 'migration=catalog/0002_note; phase=expand' })]);
    // Evento do contrato (tenancy.tenant.migration_failed.v1) para o tenant, com run_id e erro.
    const ev = await env.db.selectFrom('tenancy_outbox').select('payload').where('event_type', '=', 'tenancy.tenant.migration_failed.v1').executeTakeFirstOrThrow();
    const payload = (typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload) as { tenant_id: string; data: object };
    expect(payload).toMatchObject({ tenant_id: injected, data: { run_id: run.run_id, domain: 'catalog', version: 2, error_code: 'migration_injected_failure' } });
  });

  it('o reprocessamento migra só o pendente e o devolve a active', async () => {
    const run = await reprocessRun(env.deps(), firstRun);
    expect(run).toMatchObject({ kind: 'reprocess', status: 'completed', canary: [], succeeded: 1, failed: 0, target: { catalog: 2 } });
    expect((await resultsOf(env, run.run_id)).map((r) => [r.tenant_id, r.result])).toEqual([[injected, 'succeeded']]);
    expect(await env.stateOf(injected)).toEqual({ state: 'active', state_reason: null });
    expect(await env.versionOf(injected)).toBe(2);
    expect(await runRow(env, run.run_id)).toMatchObject({ kind: 'reprocess', canary_size: 0 });
  });

  it('erro real do banco: guarda código e posição, nunca o valor da linha', async () => {
    const victim = ids[12] as string;
    const fixed = Buffer.alloc(16, 7);
    // Dado do tenant que colide com o dado de referência da migração nova.
    await sql`INSERT INTO ${sql.id(schemaNameFor(victim), 'catalog_category')} (id, name) VALUES (${fixed}, 'SEGREDO-123')`.execute(env.root);
    const seedRef = memMigration({
      version: 3,
      name: 'seed_category',
      phase: 'expand',
      up: async (db) => void (await sql`INSERT INTO catalog_category (id, name) VALUES (${fixed}, 'SEGREDO-123')`.execute(db)),
      down: async (db) => void (await sql`DELETE FROM catalog_category WHERE id = ${fixed} LIMIT 1`.execute(db)),
    });
    const run = await runMigrations(env.deps({ migrations: [...env.catalog, seedRef] }));
    expect(run).toMatchObject({ status: 'completed_with_failures', succeeded: 49, failed: 1 });
    const row = (await resultsOf(env, run.run_id)).find((r) => r.result === 'failed');
    expect(row).toMatchObject({ tenant_id: victim, error_code: 'er_dup_entry', error_detail: 'migration=catalog/0003_seed_category; phase=expand; errno=1062; sqlstate=23000' });
    expect(JSON.stringify(row)).not.toContain('SEGREDO');
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { runMigrations } from '../orchestrator.ts';
import { InjectedMigrationFailure } from '../tenant-result.ts';
import { columnMigration, resultsOf, runRow, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// T036 — canário: 5% dos ativos (mínimo 1) primeiro; falha no canário → canary_failed e nada nos
// demais (data-model.md `migration_run.canary_size`, `migration_run.status`; REQ-TEN-034).
let env: MigrationEnv;
let ids: string[];

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(24);
  // Fora do canário: um suspenso e um arquivado entram no alvo; não podem ser canário.
  await env.db.updateTable('tenancy_tenant').set({ state: 'suspended' }).where('tenant_id', '=', uuidToBin(ids[0] as string)).execute();
  await env.db.updateTable('tenancy_tenant').set({ state: 'archived' }).where('tenant_id', '=', uuidToBin(ids[1] as string)).execute();
});
afterAll(async () => env?.stop());

describe('canário', () => {
  it('aplica primeiro no canário (2 de 22 ativos) e só depois nos demais, incluindo suspenso e arquivado', async () => {
    const order: string[] = [];
    const run = await runMigrations(env.deps({ onTenantDone: (id) => order.push(id) }));
    expect(run).toMatchObject({ kind: 'apply', status: 'completed', target: { catalog: 2 }, succeeded: 24, failed: 0, pending: 0 });
    expect(run.canary).toHaveLength(2);
    expect(run.canary).not.toContain(ids[0]);
    expect(run.canary).not.toContain(ids[1]);
    expect(order.slice(0, 2).sort()).toEqual([...run.canary].sort());
    expect(order).toHaveLength(24);
    expect(await runRow(env, run.run_id)).toMatchObject({ canary_size: 2, status: 'completed', succeeded: 24 });
    for (const id of ids) expect(await env.versionOf(id)).toBe(2);
    expect(await env.columnsOf(ids[0] as string, 'catalog_service')).toContain('note');
  });

  it('falha no canário → canary_failed, o tenant do canário fica migration_pending e nada roda nos demais', async () => {
    const next = [...env.catalog, columnMigration(3, 'extra')];
    let canaryTenant: string | undefined;
    const run = await runMigrations(
      env.deps({
        migrations: next,
        fault: (tenantId) => {
          canaryTenant ??= tenantId;
          if (tenantId === canaryTenant) throw new InjectedMigrationFailure();
        },
      }),
    );
    expect(run).toMatchObject({ status: 'canary_failed', failed: 1 });
    expect(run.canary).toContain(canaryTenant);
    const results = await resultsOf(env, run.run_id);
    // Só o canário (2 tenants) tem resultado nesta execução; os outros 22 ficaram intocados.
    expect(new Set(results.map((r) => r.tenant_id))).toEqual(new Set(run.canary));
    expect(results.find((r) => r.tenant_id === canaryTenant)).toMatchObject({ result: 'failed', error_code: 'migration_injected_failure', version: 3 });
    expect(await env.stateOf(canaryTenant as string)).toEqual({ state: 'migration_pending', state_reason: 'migration_failed' });
    const untouched = ids.filter((id) => !run.canary.includes(id));
    for (const id of untouched) {
      expect(await env.versionOf(id)).toBe(2);
      expect(await env.columnsOf(id, 'catalog_service')).not.toContain('extra');
    }
    expect(await runRow(env, run.run_id)).toMatchObject({ status: 'canary_failed', pending: 22 });
    // Depois de canary_failed não há suspensão por atraso: o release parou e o código antigo segue.
    expect((await env.stateOf(untouched[2] as string)).state).toBe('active');
  });

  it('publica migration_run.started e .failed na outbox, com tenant_id nulo', async () => {
    const events = await env.db.selectFrom('tenancy_outbox').select(['event_type', 'payload']).where('event_type', 'like', 'tenancy.migration_run.%').orderBy('created_at').execute();
    expect(events.map((e) => e.event_type)).toEqual(['tenancy.migration_run.started.v1', 'tenancy.migration_run.completed.v1', 'tenancy.migration_run.started.v1', 'tenancy.migration_run.failed.v1']);
    const raw = events.at(-1)?.payload as unknown;
    const last = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { tenant_id: null; data: { status: string } };
    expect(last).toMatchObject({ tenant_id: null, data: { status: 'canary_failed', kind: 'apply' } });
  });
});

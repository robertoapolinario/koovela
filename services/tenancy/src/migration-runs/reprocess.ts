import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { assertContractGate, contractBlocks } from './contract-gate.ts';
import { applyToTenant, executeRun, targetTenants, withRunLock, type MigrationDeps, type RunSummary } from './orchestrator.ts';

/**
 * Reprocessamento (spec 002, T044; REQ-TEN-033; data-model.md `migration_run.kind` = `reprocess`):
 * nova execução, só com os tenants que falharam na execução de origem, até o mesmo alvo. Sem
 * canário: são tenants isolados, e a falha de um não para os outros.
 */
export async function loadRun(db: Kysely<TenancyDb>, environment: string, runId: string) {
  const run = await db.selectFrom('tenancy_migration_run').selectAll().where('run_id', '=', uuidToBin(runId)).where('environment', '=', environment).executeTakeFirst();
  if (!run) throw new AppError('tenancy.migration_run_not_found', 404, { vars: { run_id: runId } });
  // mysql2 já devolve a coluna JSON como objeto.
  const target = (typeof run.target === 'string' ? JSON.parse(run.target) : run.target) as Record<string, number>;
  return { ...run, target };
}

export async function reprocessRun(deps: MigrationDeps, sourceRunId: string): Promise<RunSummary> {
  return withRunLock(deps, async (exec) => {
    const source = await loadRun(deps.db, deps.environment, sourceRunId);
    const migrations = deps.migrations.filter((m) => m.space === 'tenant' && m.domain in source.target && m.version <= (source.target[m.domain] as number));
    const failed = await deps.db
      .selectFrom('tenancy_migration_tenant_result')
      .select('tenant_id')
      .distinct()
      .where('run_id', '=', uuidToBin(sourceRunId))
      .where('result', '=', 'failed')
      .execute();
    const ids = new Set(failed.map((r) => binToUuid(r.tenant_id)));
    const tenants = (await targetTenants(deps.db)).filter((t) => ids.has(t.tenantId));
    assertContractGate(await contractBlocks(deps.db, tenants.map((t) => uuidToBin(t.tenantId)), migrations));
    return executeRun(deps, {
      kind: 'reprocess',
      target: source.target,
      canary: [],
      rest: tenants,
      attempt: (t) => applyToTenant(deps, exec, migrations, t),
      checkLag: true,
    });
  });
}

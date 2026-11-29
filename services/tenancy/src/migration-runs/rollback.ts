import { historyOf, revertMigrations } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import { executeRun, grantTables, targetTenants, withRunLock, type MigrationDeps, type RunSummary, type TenantRow } from './orchestrator.ts';
import { loadRun } from './reprocess.ts';
import { describeFailure, versionsIn, type TenantAttempt } from './tenant-result.ts';

/**
 * Rollback de uma execução (spec 002, T044; REQ-TEN-031/036; data-model.md `migration_run.kind` =
 * `rollback`). Reverte, em cada tenant tocado pela execução de origem e pelos reprocessamentos dela,
 * as migrações acima da versão de partida (`migration_tenant_result.from_version`), em ordem inversa.
 *
 * Recusas, antes de tocar em qualquer schema:
 *   - origem que não é `apply`, ou que não é a última `apply` do ambiente (`tenancy.migration_rollback_not_latest`):
 *     reverter um release antigo por baixo de um novo quebraria a ordem;
 *   - alguma migração a reverter é `contract` (`tenancy.contract_rollback_forbidden`):
 *     é preciso uma migração corretiva.
 */
interface TenantRollback {
  readonly tenant: TenantRow;
  readonly revert: readonly { readonly domain: string; readonly version: number }[];
}

export async function rollbackRun(deps: MigrationDeps, sourceRunId: string): Promise<RunSummary> {
  return withRunLock(deps, async (exec) => {
    const source = await loadRun(deps.db, deps.environment, sourceRunId);
    if (source.kind !== 'apply') throw new AppError('tenancy.migration_rollback_not_latest', 409, { vars: { run_id: sourceRunId } });
    const later = await deps.db
      .selectFrom('tenancy_migration_run')
      .select('run_id')
      .where('environment', '=', deps.environment)
      .where('kind', '=', 'apply')
      .where('started_at', '>', source.started_at)
      .executeTakeFirst();
    if (later) throw new AppError('tenancy.migration_rollback_not_latest', 409, { vars: { run_id: sourceRunId } });

    const related = await deps.db
      .selectFrom('tenancy_migration_run')
      .select('run_id')
      .where('environment', '=', deps.environment)
      .where((eb) => eb.or([eb('run_id', '=', source.run_id), eb.and([eb('kind', '=', 'reprocess'), eb('started_at', '>', source.started_at)])]))
      .execute();
    const rows = await deps.db
      .selectFrom('tenancy_migration_tenant_result')
      .select(['tenant_id', 'domain', 'from_version'])
      .where('run_id', 'in', related.map((r) => r.run_id))
      .execute();
    // Por tenant e domínio, a menor versão de partida entre a origem e os reprocessamentos.
    const from = new Map<string, Map<string, number>>();
    for (const r of rows) {
      // Linha anterior à coluna from_version: sem a versão de partida, reverter seria às cegas.
      if (r.from_version === null) throw new AppError('tenancy.migration_rollback_unavailable', 409, { vars: { run_id: sourceRunId } });
      const id = binToUuid(r.tenant_id);
      const byDomain = from.get(id) ?? new Map<string, number>();
      byDomain.set(r.domain, Math.min(byDomain.get(r.domain) ?? Infinity, r.from_version));
      from.set(id, byDomain);
    }

    const plans: TenantRollback[] = [];
    for (const tenant of (await targetTenants(deps.db)).filter((t) => from.has(t.tenantId))) {
      const byDomain = from.get(tenant.tenantId) as Map<string, number>;
      const history = await historyOf(exec, tenant.schema);
      const revert = history.filter((h) => byDomain.has(h.domain) && h.version > (byDomain.get(h.domain) as number));
      const contract = revert.find((h) => h.phase === 'contract');
      if (contract) throw new AppError('tenancy.contract_rollback_forbidden', 409, { vars: { domain: contract.domain, version: contract.version } });
      plans.push({ tenant, revert: revert.map((h) => ({ domain: h.domain, version: h.version })) });
    }

    // Alvo: a versão de partida de cada domínio (a maior entre os tenants, se divergirem).
    const target: Record<string, number> = {};
    for (const byDomain of from.values()) for (const [d, v] of byDomain) target[d] = Math.max(target[d] ?? 0, v);

    const attempt = async (t: TenantRow): Promise<TenantAttempt> => {
      const started = performance.now();
      const before = await versionsIn(exec, t.schema);
      const plan = plans.find((p) => p.tenant.tenantId === t.tenantId) as TenantRollback;
      try {
        const reverted = await revertMigrations(exec, t.schema, plan.revert, deps.migrations);
        if (reverted.length > 0) await grantTables(deps, exec, t.schema);
        return { before, after: await versionsIn(exec, t.schema), durationMs: performance.now() - started };
      } catch (e) {
        return { before, after: await versionsIn(exec, t.schema).catch(() => before), failure: describeFailure(e, undefined, plan.revert[0]?.domain ?? 'unknown'), durationMs: performance.now() - started };
      }
    };

    return executeRun(deps, {
      kind: 'rollback',
      target,
      canary: [],
      // Ordem inversa também entre tenants: os últimos migrados voltam primeiro.
      rest: plans.map((p) => p.tenant).reverse(),
      attempt,
      checkLag: false,
    });
  });
}

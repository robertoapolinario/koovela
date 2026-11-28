import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenantGateState } from '@koovela/platform-tenancy';
import type { TenancyDb } from './db.ts';
import type { TenantView } from './views.ts';

/** Estado e versões de um tenant (`getTenantStatus`; data-model.md `tenant`, `tenant_domain_version`). */
export async function getTenantView(db: Kysely<TenancyDb>, tenantId: string): Promise<TenantView | undefined> {
  const id = uuidToBin(tenantId);
  const t = await db.selectFrom('tenancy_tenant').selectAll().where('tenant_id', '=', id).executeTakeFirst();
  if (!t) return undefined;
  const versions = await db.selectFrom('tenancy_tenant_domain_version').select(['domain', 'version']).where('tenant_id', '=', id).orderBy('domain').execute();
  // Falhas da execução de migração mais recente que alcançou o tenant (US2).
  const last = await db.selectFrom('tenancy_migration_tenant_result').select('run_id').where('tenant_id', '=', id).orderBy('run_id', 'desc').limit(1).executeTakeFirst();
  const failures = last
    ? Number(
        (
          await db
            .selectFrom('tenancy_migration_tenant_result')
            .select((eb) => eb.fn.countAll<number>().as('n'))
            .where('tenant_id', '=', id)
            .where('run_id', '=', last.run_id)
            .where('result', '=', 'failed')
            .executeTakeFirstOrThrow()
        ).n,
      )
    : 0;
  return {
    tenant_id: binToUuid(t.tenant_id),
    state: t.state,
    state_reason: t.state_reason,
    synthetic: Boolean(t.synthetic),
    domain_versions: Object.fromEntries(versions.map((v) => [v.domain, Number(v.version)])),
    pending_failures: failures,
    created_at: t.created_at.toISOString(),
    last_migrated_at: t.last_migrated_at ? t.last_migrated_at.toISOString() : null,
  };
}

/**
 * Fonte do gating (T055): estado do tenant e atraso, em versões, do domínio mais atrasado em relação
 * às versões que o código espera (`expected`, das baselines em uso).
 */
export async function gateStateOf(db: Kysely<TenancyDb>, tenantId: string, expected: Readonly<Record<string, number>>): Promise<TenantGateState | undefined> {
  const id = uuidToBin(tenantId);
  const t = await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', id).executeTakeFirst();
  if (!t) return undefined;
  const versions = await db.selectFrom('tenancy_tenant_domain_version').select(['domain', 'version']).where('tenant_id', '=', id).execute();
  const lag = Math.max(0, ...Object.entries(expected).map(([d, v]) => v - Number(versions.find((x) => x.domain === d)?.version ?? 0)));
  return { state: t.state, lag };
}

/** Fonte das medidas do registro (metrics.ts, T050/T083). */
export function registrySource(db: Kysely<TenancyDb>, environment: string, schemaLimit: number) {
  return {
    schemaLimit,
    async tenantsByState() {
      const rows = await db.selectFrom('tenancy_tenant').select(['state', 'state_reason', db.fn.countAll<number>().as('n')]).groupBy(['state', 'state_reason']).execute();
      return rows.map((r) => ({ state: r.state, reason: r.state_reason, n: Number(r.n) }));
    },
    async runningHeartbeatAgeSeconds() {
      const r = await db.selectFrom('tenancy_migration_run').select('heartbeat_at').where('environment', '=', environment).where('status', '=', 'running').executeTakeFirst();
      return r ? Math.max(0, (Date.now() - r.heartbeat_at.getTime()) / 1000) : 0;
    },
    async lastFinishedRun() {
      return db.selectFrom('tenancy_migration_run').select(['status', 'kind']).where('environment', '=', environment).where('status', '<>', 'running').orderBy('started_at', 'desc').limit(1).executeTakeFirst();
    },
    async tenantSchemas() {
      const r = await db.selectFrom('tenancy_tenant').select(db.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
      return Number(r.n);
    },
  };
}

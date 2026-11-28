import { metrics, type Counter, type Histogram } from '@opentelemetry/api';

/**
 * Métricas do `tenancy` (REQ-TEN-053). Viram, no Prometheus,
 * `tenancy_provisioning_duration_seconds_*` e `tenancy_provisioning_failures_total`
 * (infra/observability/alerts/tenancy.yml). Sem rótulo por tenant (cardinalidade).
 */
let duration: Histogram | undefined;
let failures: Counter | undefined;

export function recordProvisioning(outcome: 'succeeded' | 'failed', seconds: number): void {
  const meter = metrics.getMeter('koovela-tenancy');
  duration ??= meter.createHistogram('tenancy.provisioning.duration', {
    unit: 's',
    description: 'Duração do provisionamento, de started_at a finished_at (REQ-TEN-020)',
    advice: { explicitBucketBoundaries: [1, 5, 10, 30, 60, 90, 120, 180, 300] },
  });
  failures ??= meter.createCounter('tenancy.provisioning.failures', { description: 'Provisionamentos que terminaram em provisioning_failed' });
  duration.record(seconds, { outcome });
  if (outcome === 'failed') failures.add(1);
}

/**
 * Medidas do registro (spec 002, T050/T083; REQ-TEN-053), lidas de `koovela_platform` a cada coleta.
 * Vêm do estado gravado, não de contadores do processo que migrou: o executor roda numa tarefa
 * pontual (koovela-deploy) e sai antes de qualquer coleta. No Prometheus:
 *   - `tenancy_tenants{state, reason}`: tenants por estado e motivo principal;
 *   - `tenancy_migration_run_heartbeat_age_seconds`: idade do heartbeat da execução em andamento (0 sem execução);
 *   - `tenancy_migration_run_last_status{status, kind}`: 1 no status da última execução terminada;
 *   - `tenancy_tenant_schemas` e `tenancy_tenant_schema_limit`: schemas de tenant e o limite operacional.
 * Sem rótulo por tenant (cardinalidade).
 */
export interface RegistryGaugeSource {
  tenantsByState(): Promise<readonly { state: string; reason: string | null; n: number }[]>;
  runningHeartbeatAgeSeconds(): Promise<number>;
  lastFinishedRun(): Promise<{ status: string; kind: string } | undefined>;
  tenantSchemas(): Promise<number>;
  readonly schemaLimit: number;
}

let registered = false;

export function registerRegistryGauges(source: RegistryGaugeSource): void {
  if (registered) return;
  registered = true;
  const meter = metrics.getMeter('koovela-tenancy');
  const tenants = meter.createObservableGauge('tenancy.tenants', { description: 'Tenants por estado e motivo principal (data-model.md tenant.state, tenant.state_reason)' });
  const heartbeat = meter.createObservableGauge('tenancy.migration_run.heartbeat_age', { unit: 's', description: 'Idade do heartbeat da execução de migração em andamento; 0 sem execução' });
  const last = meter.createObservableGauge('tenancy.migration_run.last_status', { description: '1 no status e tipo da última execução de migração terminada' });
  const schemas = meter.createObservableGauge('tenancy.tenant_schemas', { description: 'Schemas de tenant no registro (todos os estados)' });
  const limit = meter.createObservableGauge('tenancy.tenant_schema_limit', { description: 'Limite operacional de schemas de tenant por instância (TENANT_SCHEMA_LIMIT)' });
  meter.addBatchObservableCallback(
    async (r) => {
      try {
        for (const row of await source.tenantsByState()) r.observe(tenants, row.n, { state: row.state, reason: row.reason ?? 'none' });
        r.observe(heartbeat, await source.runningHeartbeatAgeSeconds());
        const run = await source.lastFinishedRun();
        if (run) r.observe(last, 1, { status: run.status, kind: run.kind });
        r.observe(schemas, await source.tenantSchemas());
        r.observe(limit, source.schemaLimit);
      } catch {
        // Banco fora do ar: a coleta segue sem estas séries (o alerta de banco é da 001).
      }
    },
    [tenants, heartbeat, last, schemas, limit],
  );
}

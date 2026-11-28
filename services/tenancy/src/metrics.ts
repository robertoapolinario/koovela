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

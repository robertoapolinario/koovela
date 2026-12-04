import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('koovela.catalog');

const versionsActivatedTotal = meter.createCounter('catalog_scheduled_versions_activated_total', {
  description: 'Versões agendadas ativadas pelo job periódico (T009/T053)',
});

const versionAtDurationMs = meter.createHistogram('catalog_version_at_duration_ms', {
  description: 'Latência da consulta interna de versão vigente em T',
  unit: 'ms',
});

const publicPurgeTotal = meter.createCounter('catalog_public_cache_purge_total', {
  description: 'Chamadas de purge do catálogo público na borda',
});

export function recordActivatedVersion(kind: 'service' | 'branch_price' | 'combo' | 'package'): void {
  versionsActivatedTotal.add(1, { kind });
}

export function recordVersionAtLatency(ms: number): void {
  versionAtDurationMs.record(ms);
}

export function recordPublicPurge(result: 'ok' | 'skipped' | 'error'): void {
  publicPurgeTotal.add(1, { result });
}

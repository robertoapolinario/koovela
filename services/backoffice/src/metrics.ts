import { metrics, type Histogram, type Counter } from '@opentelemetry/api';

/**
 * Métricas do `backoffice` (spec 004). No Prometheus:
 *   - `backoffice_audit_ingest_lag_seconds`: atraso entre a ação e o registro na trilha (meta ≤ 30 s p95;
 *     alerta acima de 120 s, T021);
 *   - `backoffice_audit_chain_verifications_total{result}`: verificações diárias (ok | broken);
 *   - `backoffice_audit_seals_total{status}`: selos gravados fora do banco (written | failed);
 *   - `flags_evaluations_total{flag,value}` e `flags_kill_switch_triggered_total{flag}`.
 * Sem rótulo por pessoa ou tenant.
 */
const meter = () => metrics.getMeter('koovela-backoffice');
let lag: Histogram | undefined;
let verifications: Counter | undefined;
let seals: Counter | undefined;
let killSwitch: Counter | undefined;

export function recordIngestLag(seconds: number): void {
  lag ??= meter().createHistogram('backoffice.audit.ingest_lag', { description: 'Atraso entre a ação e o registro na trilha central', unit: 's' });
  lag.record(Math.max(0, seconds));
}
export function recordVerification(result: 'ok' | 'broken'): void {
  verifications ??= meter().createCounter('backoffice.audit.chain_verifications', { description: 'Verificações diárias da cadeia' });
  verifications.add(1, { result });
}
export function recordSeal(status: 'written' | 'failed'): void {
  seals ??= meter().createCounter('backoffice.audit.seals', { description: 'Selos diários gravados fora do banco' });
  seals.add(1, { status });
}
export function recordKillSwitch(flag: string): void {
  killSwitch ??= meter().createCounter('flags.kill_switch_triggered', { description: 'Interruptores de emergência acionados' });
  killSwitch.add(1, { flag });
}

let sealGauge = false;
/** Momento do último selo gravado fora da OCI (`backoffice_audit_last_seal_written_timestamp_seconds`; alerta AuditSealMissing). */
export function registerSealGauge(lastWritten: () => Promise<Date | null>): void {
  if (sealGauge) return;
  sealGauge = true;
  const g = meter().createObservableGauge('backoffice.audit.last_seal_written_timestamp', { description: 'Último selo diário gravado fora do banco', unit: 's' });
  g.addCallback(async (r) => {
    const d = await lastWritten().catch(() => null);
    if (d) r.observe(Math.floor(d.getTime() / 1000));
  });
}

let flagGauge = false;
/** Flags por estado (`backoffice_flags{state}`; alerta FlagsExpired, T059). */
export function registerFlagStateGauge(states: () => Promise<Record<string, number>>): void {
  if (flagGauge) return;
  flagGauge = true;
  const g = meter().createObservableGauge('backoffice.flags', { description: 'Feature flags por estado' });
  g.addCallback(async (r) => {
    for (const [state, n] of Object.entries(await states().catch(() => ({})))) r.observe(n, { state });
  });
}

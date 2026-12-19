import { metrics } from '@opentelemetry/api';

/**
 * Métricas de pagamentos para o painel "Pagamentos" e os alertas (spec 012, T061). Sem rótulo por tenant,
 * consumidor ou valor (CONST: sem PII em log e métrica).
 */
const meter = metrics.getMeter('koovela.payments');

/** Checkouts por meio e resultado (`approved`, `pending`, `refused`, `failed`, `unknown` ou `error`). */
export const checkoutTotal = meter.createCounter('payments_checkout_total', {
  description: 'Checkouts por meio de pagamento e resultado',
});

/**
 * Limites de bucket (em ms) do histograma `payments_confirm_duration_ms`. Inclui 10 000 ms (meta SC-002)
 * e limites acima para que o alerta `PaymentsConfirmLatencyHigh` (`p95 > 10000`) possa disparar.
 */
export const CONFIRM_DURATION_BUCKET_BOUNDARIES_MS = [
  100, 250, 500, 1000, 2500, 5000, 10000, 15000, 30000, 60000,
] as const;

/** Tempo entre a aprovação no PSP e a confirmação gravada na Koovela, em ms (SC-002: p95 ≤ 10 s). */
export const confirmDurationMs = meter.createHistogram('payments_confirm_duration_ms', {
  description: 'Latência da confirmação após a aprovação do PSP, em ms',
  unit: 'ms',
  advice: { explicitBucketBoundaries: [...CONFIRM_DURATION_BUCKET_BOUNDARIES_MS] },
});

/** Falhas ao calcular ou gravar o split de um pagamento aprovado. */
export const splitFailuresTotal = meter.createCounter('payments_split_failures_total', {
  description: 'Falhas ao calcular ou gravar o split de um pagamento aprovado',
});

/** Eventos de chargeback do PSP por tipo e resultado. */
export const chargebacksTotal = meter.createCounter('payments_chargebacks_total', {
  description: 'Eventos de chargeback do PSP por tipo (opened, won, lost) e resultado',
});

/** Divergências novas da conciliação diária, por tipo (SC-005: toda divergência alerta no mesmo dia). */
export const reconciliationIssuesTotal = meter.createCounter(
  'payments_reconciliation_issues_total',
  {
    description: 'Divergências novas encontradas pela conciliação diária',
  },
);

/** Rodadas da conciliação por tenant, por resultado (`ok` ou `diverged`). */
export const reconciliationRunsTotal = meter.createCounter('payments_reconciliation_runs_total', {
  description: 'Rodadas da conciliação diária por tenant',
});

const reconciliationSnapshot = { taken: false, open: 0, stale: 0 };

/**
 * Divergências abertas e as abertas há mais de 2 dias úteis (SC-005), somadas em todos os tenants na última rodada do
 * job diário. Só o processo que rodou o job publica estas séries.
 */
export function recordReconciliationSnapshot(s: {
  readonly open: number;
  readonly stale: number;
}): void {
  reconciliationSnapshot.taken = true;
  reconciliationSnapshot.open = s.open;
  reconciliationSnapshot.stale = s.stale;
}

const reconciliationOpen = meter.createObservableGauge('payments_reconciliation_issues_open', {
  description:
    'Divergências da conciliação abertas em todos os tenants, na última rodada do job diário',
});
const reconciliationStale = meter.createObservableGauge('payments_reconciliation_issues_stale', {
  description: 'Divergências abertas há mais de 2 dias úteis, na última rodada do job diário',
});
meter.addBatchObservableCallback(
  (r) => {
    if (!reconciliationSnapshot.taken) return;
    r.observe(reconciliationOpen, reconciliationSnapshot.open);
    r.observe(reconciliationStale, reconciliationSnapshot.stale);
  },
  [reconciliationOpen, reconciliationStale],
);

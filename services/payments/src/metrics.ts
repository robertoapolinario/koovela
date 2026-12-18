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

/** Tempo entre a aprovação no PSP e a confirmação gravada na Koovela, em ms (SC-002: p95 ≤ 10 s). */
export const confirmDurationMs = meter.createHistogram('payments_confirm_duration_ms', {
  description: 'Latência da confirmação após a aprovação do PSP, em ms',
  unit: 'ms',
});

/** Falhas ao calcular ou gravar o split de um pagamento aprovado. */
export const splitFailuresTotal = meter.createCounter('payments_split_failures_total', {
  description: 'Falhas ao calcular ou gravar o split de um pagamento aprovado',
});

/** Eventos de chargeback do PSP por tipo e resultado. */
export const chargebacksTotal = meter.createCounter('payments_chargebacks_total', {
  description: 'Eventos de chargeback do PSP por tipo (opened, won, lost) e resultado',
});

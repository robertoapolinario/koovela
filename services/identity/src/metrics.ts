import { metrics, type Counter } from '@opentelemetry/api';

/**
 * Métricas do `identity` (spec 003, T032; REQ-IDN-013). No Prometheus:
 *   - `identity_otp_sms_sent_total{provider}`: SMS enviados (gasto = enviados × custo unitário);
 *   - `identity_otp_sms_delivery_total{status}`: status do webhook do provedor (taxa de entrega);
 *   - `identity_otp_requests_total{result}`: pedidos aceitos e recusados por limite.
 * Sem rótulo por pessoa ou tenant.
 */
let sent: Counter | undefined;
let delivery: Counter | undefined;
let requests: Counter | undefined;
const meter = () => metrics.getMeter('koovela-identity');

export function recordSmsSent(provider: string): void {
  sent ??= meter().createCounter('identity.otp.sms_sent', { description: 'SMS de OTP enviados' });
  sent.add(1, { provider });
}

export function recordSmsDelivery(status: 'delivered' | 'failed'): void {
  delivery ??= meter().createCounter('identity.otp.sms_delivery', { description: 'Status de entrega do SMS de OTP (webhook do provedor)' });
  delivery.add(1, { status });
}

export function recordOtpRequest(result: 'accepted' | 'rate_limited' | 'turnstile_required' | 'invalid'): void {
  requests ??= meter().createCounter('identity.otp.requests', { description: 'Pedidos de OTP por resultado' });
  requests.add(1, { result });
}

/**
 * Teto e custo unitário do SMS (centavos, bigint na origem), como medidas para o alerta de gasto
 * diário. A fonte é a configuração até o back-office (spec 021) assumir o ajuste do teto.
 */
export interface SmsBudgetSource {
  dailyBudget(): Promise<bigint>;
  unitCost(): Promise<bigint>;
}

let budgetRegistered = false;
export function registerSmsBudgetGauges(source: SmsBudgetSource): void {
  if (budgetRegistered) return;
  budgetRegistered = true;
  const budget = meter().createObservableGauge('identity.otp.sms_daily_budget_cents', { description: 'Teto diário de gasto com SMS de OTP, em centavos (REQ-IDN-013)' });
  const cost = meter().createObservableGauge('identity.otp.sms_unit_cost_cents', { description: 'Custo de um SMS de OTP, em centavos' });
  meter().addBatchObservableCallback(
    async (r) => {
      // Exposição como medida: a conta em centavos continua bigint na origem.
      r.observe(budget, Number(await source.dailyBudget()));
      r.observe(cost, Number(await source.unitCost()));
    },
    [budget, cost],
  );
}

let lockouts: Counter | undefined;
let revokedSessions: Counter | undefined;
let supportSessions: Counter | undefined;

/** Contas da equipe bloqueadas por falhas seguidas (`identity_staff_lockouts_total`; REQ-IDN-023). */
export function recordLockout(): void {
  lockouts ??= meter().createCounter('identity.staff.lockouts', { description: 'Bloqueios de conta da equipe por falhas seguidas' });
  lockouts.add(1);
}

/** Sessões revogadas por motivo (`identity_sessions_revoked_total{reason}`). */
export function recordSessionsRevoked(reason: string, count: number): void {
  revokedSessions ??= meter().createCounter('identity.sessions.revoked', { description: 'Sessões revogadas por motivo' });
  revokedSessions.add(count, { reason });
}

/** Sessões de suporte abertas e encerradas (`identity_support_sessions_total{event}`; REQ-IDN-060). */
export function recordSupportSession(event: 'opened' | 'closed', count = 1): void {
  supportSessions ??= meter().createCounter('identity.support_sessions', { description: 'Sessões de suporte abertas e encerradas' });
  supportSessions.add(count, { event });
}

import { metrics } from '@opentelemetry/api';

/** Contagens do painel e dos alertas de avisos (spec 011, T049, T054 e T065). Sem rótulo por tenant nem por pessoa. */
const meter = metrics.getMeter('koovela.notification');
const limitReached = meter.createCounter('notification_limit_reached_total', { description: 'SMS pedidos com o limite diário do tenant já atingido (REQ-NOT-062)' });
const quotaThreshold = meter.createCounter('notification_quota_threshold_total', { description: 'Tenants que chegaram a 80% da cota mensal (REQ-NOT-063)' });
const purged = meter.createCounter('notification_retention_deleted_total', { description: 'Linhas apagadas pela retenção, por categoria' });

export const recordLimitReached = (channel: 'sms'): void => limitReached.add(1, { channel });
export const recordQuotaThreshold = (channel: 'sms'): void => quotaThreshold.add(1, { channel });
export const recordPurged = (category: string, count: number): void => purged.add(count, { category });

/** Publica as séries dos alertas em zero: sem isso, o Prometheus não vê o primeiro incremento. */
export function primeAlertMetrics(): void {
  limitReached.add(0, { channel: 'sms' });
  quotaThreshold.add(0, { channel: 'sms' });
}

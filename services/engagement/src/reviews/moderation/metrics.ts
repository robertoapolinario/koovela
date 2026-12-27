import { metrics } from '@opentelemetry/api';

/** Sem rótulo por negócio, autor ou texto (CONST: sem PII em métrica). */
const meter = metrics.getMeter('koovela.engagement');
let overdue: number | undefined;

meter
  .createObservableGauge('engagement_moderation_overdue', { description: 'Avaliações retidas ou denunciadas com o prazo de decisão vencido (SC-004)' })
  .addCallback((r) => {
    if (overdue !== undefined) r.observe(overdue);
  });

export function recordOverdue(count: number): void {
  overdue = count;
}

import { metrics } from '@opentelemetry/api';

/** Contagens do painel "Avaliações" (spec 016, T037). Sem rótulo por negócio, autor ou texto. */
const meter = metrics.getMeter('koovela.engagement');
const completed = meter.createCounter('engagement_appointments_completed_total', { description: 'Atendimentos concluídos, base da taxa de avaliação (SC-003)' });
const events = meter.createCounter('engagement_review_events_total', { description: 'Eventos das avaliações por tipo e, nas retidas, por motivo' });

export const recordCompleted = (): void => completed.add(1);
export const recordReviewEvent = (eventType: string, holdReason: unknown): void => events.add(1, { event_type: eventType, ...(typeof holdReason === 'string' ? { hold_reason: holdReason } : {}) });

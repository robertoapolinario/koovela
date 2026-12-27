import { metrics } from '@opentelemetry/api';

const meter = metrics.getMeter('koovela.scheduling');

/** Métrica de recusa na escrita após horário exibido livre (T047 / SC-005). */
export const slotTakenAfterDisplayTotal = meter.createCounter('scheduling_slot_taken_after_display_total', {
  description: 'Total de tentativas de ocupação recusadas com slot_taken (para acompanhar taxa < 2% SC-005)',
});

export const occupancyConflictTotal = meter.createCounter('scheduling_occupancy_conflicts_total', {
  description: 'Total de conflitos de ocupação por motivo',
});

export const holdCreatedTotal = meter.createCounter('scheduling_hold_created_total', {
  description: 'Total de reservas temporárias criadas',
});

export const holdExpiredTotal = meter.createCounter('scheduling_hold_expired_total', {
  description: 'Total de reservas temporárias liberadas por expiração',
});

export const outsideHoursTotal = meter.createCounter('scheduling_outside_hours_total', {
  description: 'Total de encaixes fora do horário por filial',
});

export const availabilityDurationMs = meter.createHistogram('scheduling_availability_duration_ms', {
  description: 'Latência da consulta de disponibilidade em ms',
  unit: 'ms',
});

export const occupancyWriteDurationMs = meter.createHistogram('scheduling_occupancy_write_duration_ms', {
  description: 'Latência da escrita transacional de ocupação em ms',
  unit: 'ms',
});

export const cacheHitsTotal = meter.createCounter('scheduling_cache_hits_total', {
  description: 'Acertos do cache de tempo livre em Redis',
});

export const cacheMissesTotal = meter.createCounter('scheduling_cache_misses_total', {
  description: 'Faltas/fallback do cache de tempo livre em Redis',
});

export const invalidationLagMs = meter.createHistogram('scheduling_invalidation_lag_ms', {
  description: 'Atraso de invalidação do cache de tempo livre a partir do evento de origem em ms',
  unit: 'ms',
});

export const doubleBookingDetectedTotal = meter.createCounter('scheduling_double_booking_detected_total', {
  description: 'Total de violações detectadas pelo verificador diário/periódico de invariantes (meta: 0)',
});

export const appointmentCreatedTotal = meter.createCounter('scheduling_appointment_created_total', {
  description: 'Total de agendamentos criados por origem e canal',
});

export const appointmentTransitionTotal = meter.createCounter('scheduling_appointment_transition_total', {
  description: 'Total de transições do ciclo de vida do agendamento por estado de destino',
});

export const appointmentConfirmDurationMs = meter.createHistogram('scheduling_appointment_confirm_duration_ms', {
  description: 'Latência do comando de confirmação em ms',
  unit: 'ms',
});

export const appointmentOfflineSyncTotal = meter.createCounter('scheduling_appointment_offline_sync_total', {
  description: 'Total de registros de comparecimento sincronizados offline',
});

/** Duração de uma rodada do job diário das séries, em ms (spec 013, T041). */
export const seriesMaterializeDurationMs = meter.createHistogram('scheduling_series_materialize_duration_ms', {
  description: 'Duração de uma rodada do job diário que completa as 4 futuras das séries, em ms',
  unit: 'ms',
});

/** Vezes de série por resultado: `materialized`, `in_conflict` ou `skipped` com o motivo (spec 013, T041). */
export const seriesOccurrencesTotal = meter.createCounter('scheduling_series_occurrences_total', {
  description: 'Vezes de série materializadas, em conflito ou puladas, por resultado e motivo',
});

/** Cobranças automáticas do sinal por resultado: `sent`, `declined` ou `retry` (spec 013, T043). */
export const seriesDepositChargesTotal = meter.createCounter('scheduling_series_deposit_charges_total', {
  description: 'Cobranças automáticas do sinal das vezes de série, por resultado',
});

const seriesSnapshot = { taken: false, active: 0, openConflicts: 0 };

/**
 * Fotografia do job diário: séries ativas e conflitos em aberto em todos os tenants, sem rótulo por tenant.
 * Só o processo que rodou o job informa os valores; os demais não publicam estas séries.
 */
const slotOffersTotal = meter.createCounter('scheduling_slot_offers_total', {
  description: 'Ofertas de vaga por tipo (waitlist, idle), rodada (1, 2 ou 3+) e resultado (sent, accepted, lost, expired, declined)',
});
const slotOfferDelayMs = meter.createHistogram('scheduling_slot_offer_delay_ms', {
  description: 'Tempo entre o horário ficar livre e a primeira rodada da fila sair, em ms (REQ-FIL-062, até 1 minuto)',
  unit: 'ms',
});

/** Painel "Fila e horário ocioso" (spec 014, T044). Sem rótulo por negócio nem por pessoa. */
export const recordSlotOffer = (kind: 'waitlist' | 'idle', round: number, outcome: string): void => slotOffersTotal.add(1, { kind, round: round > 2 ? '3+' : String(round), outcome });
export const recordOfferDelay = (freedAt: string, now: Date): void => slotOfferDelayMs.record(Math.max(0, now.getTime() - Date.parse(freedAt)));

export function recordSeriesSnapshot(s: { readonly active: number; readonly openConflicts: number }): void {
  seriesSnapshot.taken = true;
  seriesSnapshot.active = s.active;
  seriesSnapshot.openConflicts = s.openConflicts;
}

const seriesActive = meter.createObservableGauge('scheduling_series_active', {
  description: 'Séries ativas em todos os tenants, na última rodada do job diário',
});
const seriesConflictsOpen = meter.createObservableGauge('scheduling_series_conflicts_open', {
  description: 'Vezes de série em conflito aguardando escolha, na última rodada do job diário',
});
meter.addBatchObservableCallback(
  (r) => {
    if (!seriesSnapshot.taken) return;
    r.observe(seriesActive, seriesSnapshot.active);
    r.observe(seriesConflictsOpen, seriesSnapshot.openConflicts);
  },
  [seriesActive, seriesConflictsOpen],
);

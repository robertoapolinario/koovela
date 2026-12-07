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

import type { ScheduleItem } from '@koovela/sdk/workforce';

export type ScheduleInterval = ScheduleItem['intervals'][number];

/**
 * Escala vigente da filial em `refDate`, seguindo a mesma regra de `getWorkIntervals`:
 * `valid_from <= refDate` e `(valid_to === null || valid_to >= refDate)`, vencendo a mais recente
 * por `valid_from` e depois por `schedule_id` (UUIDv7, ordem cronológica).
 */
export function activeScheduleFor(
  schedules: readonly ScheduleItem[],
  branchId: string,
  refDate: string,
): ScheduleItem | undefined {
  const candidates = schedules.filter(
    (s) =>
      s.branch_id === branchId &&
      s.valid_from <= refDate &&
      (s.valid_to == null || s.valid_to >= refDate),
  );
  candidates.sort((a, b) => {
    if (a.valid_from !== b.valid_from) return b.valid_from.localeCompare(a.valid_from);
    return b.schedule_id.localeCompare(a.schedule_id);
  });
  return candidates[0];
}

/**
 * Acrescenta ou substitui um dia da semana preservando os demais dias vigentes da mesma filial.
 */
export function mergeScheduleDay(
  schedules: readonly ScheduleItem[],
  branchId: string,
  validFrom: string,
  day: ScheduleInterval,
): ScheduleInterval[] {
  const current = activeScheduleFor(schedules, branchId, validFrom);
  const kept = (current?.intervals ?? []).filter((iv) => iv.weekday !== day.weekday);
  return [...kept, day].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start));
}

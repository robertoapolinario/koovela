import { describe, expect, it } from 'vitest';
import type { ScheduleItem } from '@koovela/sdk/workforce';
import { activeScheduleFor, mergeScheduleDay } from './schedule-merge.ts';

const BRANCH_A = '01900000-0000-7000-8000-000000000001';
const BRANCH_B = '01900000-0000-7000-8000-000000000002';
const PRO = '01900000-0000-7000-8000-000000000010';

function sched(id: string, branchId: string, validFrom: string, intervals: ScheduleItem['intervals'], validTo: string | null = null): ScheduleItem {
  return { schedule_id: id, professional_id: PRO, branch_id: branchId, valid_from: validFrom, valid_to: validTo, intervals };
}

describe('schedule-merge (007 — escala semanal preserva os outros dias)', () => {
  it('salvar de segunda a sexta acumula os cinco dias vigentes', () => {
    let list: ScheduleItem[] = [];
    for (const weekday of [1, 2, 3, 4, 5]) {
      const merged = mergeScheduleDay(list, BRANCH_A, '2026-12-28', { weekday, start: '09:00', end: '18:00' });
      list = [sched(`s-${weekday}`, BRANCH_A, '2026-12-28', merged), ...list];
    }

    const active = activeScheduleFor(list, BRANCH_A, '2026-12-28');
    expect(active).toBeDefined();
    expect(active?.intervals).toEqual([
      { weekday: 1, start: '09:00', end: '18:00' },
      { weekday: 2, start: '09:00', end: '18:00' },
      { weekday: 3, start: '09:00', end: '18:00' },
      { weekday: 4, start: '09:00', end: '18:00' },
      { weekday: 5, start: '09:00', end: '18:00' },
    ]);
  });

  it('mudar um dia (quarta) atualiza só esse dia e não apaga os demais', () => {
    const existing: ScheduleItem[] = [
      sched('s-week', BRANCH_A, '2026-12-01', [
        { weekday: 1, start: '09:00', end: '18:00' },
        { weekday: 2, start: '09:00', end: '18:00' },
        { weekday: 3, start: '09:00', end: '18:00' },
        { weekday: 4, start: '09:00', end: '18:00' },
        { weekday: 5, start: '09:00', end: '18:00' },
      ]),
      sched('s-other-branch', BRANCH_B, '2026-12-20', [
        { weekday: 6, start: '10:00', end: '14:00' },
      ]),
    ];

    const updated = mergeScheduleDay(existing, BRANCH_A, '2026-12-28', { weekday: 3, start: '10:00', end: '16:00' });
    expect(updated).toEqual([
      { weekday: 1, start: '09:00', end: '18:00' },
      { weekday: 2, start: '09:00', end: '18:00' },
      { weekday: 3, start: '10:00', end: '16:00' },
      { weekday: 4, start: '09:00', end: '18:00' },
      { weekday: 5, start: '09:00', end: '18:00' },
    ]);
  });

  it('activeScheduleFor escolhe apenas a versão vigente mais recente da filial', () => {
    const list: ScheduleItem[] = [
      sched('s-future', BRANCH_A, '2027-02-01', [{ weekday: 1, start: '08:00', end: '12:00' }]),
      sched('s-active', BRANCH_A, '2026-12-10', [{ weekday: 1, start: '09:00', end: '18:00' }]),
      sched('s-old', BRANCH_A, '2026-01-01', [{ weekday: 2, start: '09:00', end: '17:00' }]),
    ];

    expect(activeScheduleFor(list, BRANCH_A, '2026-12-28')?.schedule_id).toBe('s-active');
    expect(activeScheduleFor(list, BRANCH_B, '2026-12-28')).toBeUndefined();
  });
});

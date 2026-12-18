import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { expand, type Frequency, type RecurrenceRule } from './expand.ts';
import { rebaseRule, utcToLocal } from './rebase.ts';

const TZ = 'America/Sao_Paulo';
const frequencies: Frequency[] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position'];

describe('rebaseRule (013 R5, "esta e as próximas")', () => {
  it('a sequência escolhida cai na nova data e hora, e as seguintes mantêm o intervalo da frequência', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...frequencies),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 400 }),
        fc.constantFrom('08:00', '10:30', '19:45'),
        (frequency, sequence, offsetDays, time) => {
          const base: RecurrenceRule = { anchorDate: '2026-08-03', localTime: '10:00', frequency, monthPosition: frequency === 'monthly_by_weekday_position' ? 1 : null, ends: { kind: 'never' }, timeZone: TZ };
          const target = expand(base, sequence, 1)[0]!.localDate;
          const [y, m, d] = target.split('-').map(Number) as [number, number, number];
          const moved = new Date(Date.UTC(y, m - 1, d + (offsetDays % 6)));
          const newDate = moved.toISOString().slice(0, 10);
          const next = rebaseRule(base, sequence, newDate, time);
          const [first, second] = expand(next, sequence, 2);
          expect(first!.localDate).toBe(newDate);
          expect(utcToLocal(first!.startUtc, TZ)).toEqual({ date: newDate, time });
          if (frequency !== 'monthly_by_weekday_position') {
            const gap = (second!.startUtc.getTime() - first!.startUtc.getTime()) / 86_400_000;
            expect(Math.round(gap)).toBe({ weekly: 7, every_2_weeks: 14, every_3_weeks: 21, every_4_weeks: 28 }[frequency]);
          }
        },
      ),
    );
  });

  it('utcToLocal respeita o fuso, inclusive o horário de verão de 2018', () => {
    expect(utcToLocal(new Date('2018-11-04T03:00:00.000Z'), TZ)).toEqual({ date: '2018-11-04', time: '01:00' });
    expect(utcToLocal(new Date('2026-08-10T13:00:00.000Z'), TZ)).toEqual({ date: '2026-08-10', time: '10:00' });
  });
});

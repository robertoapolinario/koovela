import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { localDateIsoOf, localPartsOf, weekdayIsoOf } from '@koovela/domain-time-grid';
import { expand, firstSequenceAtOrAfter, InvalidRecurrenceRule, type Frequency, type MonthPosition, type RecurrenceRule } from './expand.ts';

const ZONES = ['America/Sao_Paulo', 'America/Manaus', 'America/Noronha', 'Europe/Lisbon', 'America/New_York'] as const;
const WEEKLY: readonly Frequency[] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks'];
const STEP_DAYS: Record<string, number> = { weekly: 7, every_2_weeks: 14, every_3_weeks: 21, every_4_weeks: 28 };

const dateArb = fc
  .date({ min: new Date('2015-01-01T00:00:00Z'), max: new Date('2030-12-31T00:00:00Z'), noInvalidDate: true })
  .map((d) => d.toISOString().slice(0, 10));
const timeArb = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom(0, 15, 30, 45))
  .map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
const positionArb = fc.constantFrom<MonthPosition>(1, 2, 3, 4, 'last');

function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
}

describe('expand — propriedades (portão de merge, REQ-SER-001, research R2)', () => {
  it('semanal e a cada 2, 3 ou 4 semanas: passo fixo em dias locais e mesmo dia da semana', () => {
    fc.assert(
      fc.property(dateArb, timeArb, fc.constantFrom(...WEEKLY), fc.constantFrom(...ZONES), (anchor, time, frequency, timeZone) => {
        const rule: RecurrenceRule = { anchorDate: anchor, localTime: time, frequency, ends: { kind: 'never' }, timeZone };
        const occ = expand(rule, 1, 12);
        expect(occ).toHaveLength(12);
        expect(occ[0]!.localDate).toBe(anchor);
        occ.forEach((o, i) => {
          expect(o.sequence).toBe(i + 1);
          expect(daysBetween(anchor, o.localDate)).toBe(i * STEP_DAYS[frequency]!);
          expect(weekdayIsoOf(o.localDate)).toBe(weekdayIsoOf(anchor));
        });
      }),
    );
  });

  it('mensal por posição: mesmo dia da semana, um por mês, na posição pedida (todas existem em todo mês)', () => {
    fc.assert(
      fc.property(dateArb, timeArb, positionArb, fc.constantFrom(...ZONES), (anchor, time, position, timeZone) => {
        const rule: RecurrenceRule = { anchorDate: anchor, localTime: time, frequency: 'monthly_by_weekday_position', monthPosition: position, ends: { kind: 'never' }, timeZone };
        const occ = expand(rule, 1, 14);
        const [y0, m0] = anchor.split('-').map(Number) as [number, number];
        occ.forEach((o, i) => {
          const [y, m, d] = o.localDate.split('-').map(Number) as [number, number, number];
          expect((y - y0) * 12 + (m - m0)).toBe(i);
          expect(weekdayIsoOf(o.localDate)).toBe(weekdayIsoOf(anchor));
          const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
          if (position === 'last') expect(d + 7).toBeGreaterThan(dim);
          else expect(Math.ceil(d / 7)).toBe(position);
        });
      }),
    );
  });

  it('a hora local é a da regra em toda ocorrência, salvo hora inexistente (pulo do horário de verão), que vai para depois', () => {
    fc.assert(
      fc.property(dateArb, timeArb, fc.constantFrom(...WEEKLY), fc.constantFrom(...ZONES), (anchor, time, frequency, timeZone) => {
        const rule: RecurrenceRule = { anchorDate: anchor, localTime: time, frequency, ends: { kind: 'never' }, timeZone };
        for (const o of expand(rule, 1, 30)) {
          const p = localPartsOf(o.startUtc, timeZone);
          const got = p.hour * 60 + p.minute;
          const want = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
          expect(localDateIsoOf(o.startUtc, timeZone)).toBe(o.localDate);
          expect(got).toBeGreaterThanOrEqual(want);
          expect(got - want).toBeLessThanOrEqual(60);
        }
      }),
    );
  });

  it('fim por N, por data ou nunca', () => {
    fc.assert(
      fc.property(dateArb, timeArb, fc.constantFrom(...WEEKLY), fc.integer({ min: 2, max: 52 }), fc.integer({ min: 0, max: 400 }), (anchor, time, frequency, n, extraDays) => {
        const base = { anchorDate: anchor, localTime: time, frequency, timeZone: 'America/Sao_Paulo' } as const;
        const byN = expand({ ...base, ends: { kind: 'after_n', count: n } }, 1, 100);
        expect(byN).toHaveLength(n);
        const until = new Date(Date.parse(`${anchor}T00:00:00Z`) + extraDays * 86_400_000).toISOString().slice(0, 10);
        const byDate = expand({ ...base, ends: { kind: 'on_date', date: until } }, 1, 200);
        expect(byDate.length).toBe(Math.floor(extraDays / STEP_DAYS[frequency]!) + 1);
        expect(byDate.every((o) => o.localDate <= until)).toBe(true);
        expect(expand({ ...base, ends: { kind: 'never' } }, 1, 60)).toHaveLength(60);
      }),
    );
  });

  it('determinística e contínua: expandir a partir de k dá o mesmo que o trecho da expansão inteira', () => {
    fc.assert(
      fc.property(dateArb, timeArb, fc.constantFrom<Frequency>(...WEEKLY, 'monthly_by_weekday_position'), positionArb, fc.integer({ min: 1, max: 20 }), (anchor, time, frequency, position, k) => {
        const rule: RecurrenceRule = { anchorDate: anchor, localTime: time, frequency, monthPosition: position, ends: { kind: 'never' }, timeZone: 'America/Sao_Paulo' };
        const all = expand(rule, 1, 30);
        const tail = expand(rule, k, 30 - k + 1);
        expect(tail.map((o) => [o.sequence, o.startUtc.getTime()])).toEqual(all.slice(k - 1).map((o) => [o.sequence, o.startUtc.getTime()]));
        const instants = all.map((o) => o.startUtc.getTime());
        expect([...instants].sort((a, b) => a - b)).toEqual(instants);
        const at = all[k - 1]!.startUtc;
        expect(firstSequenceAtOrAfter(rule, at)).toBe(k);
      }),
    );
  });
});

describe('expand — horário de verão histórico (base IANA)', () => {
  it('São Paulo em 2018: 00:00 de 04/11 não existe e vai para 01:00; o UTC muda de −03 para −02', () => {
    const occ = expand({ anchorDate: '2018-10-28', localTime: '00:00', frequency: 'weekly', ends: { kind: 'after_n', count: 3 }, timeZone: 'America/Sao_Paulo' }, 1, 3);
    expect(occ.map((o) => o.startUtc.toISOString())).toEqual(['2018-10-28T03:00:00.000Z', '2018-11-04T03:00:00.000Z', '2018-11-11T02:00:00.000Z']);
  });

  it('São Paulo depois do fim do horário de verão (2019): 10:00 é sempre 13:00 UTC', () => {
    const occ = expand({ anchorDate: '2019-10-01', localTime: '10:00', frequency: 'every_2_weeks', ends: { kind: 'after_n', count: 10 }, timeZone: 'America/Sao_Paulo' }, 1, 10);
    expect(occ.every((o) => o.startUtc.toISOString().endsWith('T13:00:00.000Z'))).toBe(true);
  });
});

describe('expand — validação', () => {
  it('recusa after_n fora de 2–52, mensal sem posição e horário inválido', () => {
    const base = { anchorDate: '2026-12-01', localTime: '10:00', frequency: 'weekly', timeZone: 'America/Sao_Paulo' } as const;
    expect(() => expand({ ...base, ends: { kind: 'after_n', count: 1 } }, 1, 4)).toThrow(InvalidRecurrenceRule);
    expect(() => expand({ ...base, ends: { kind: 'after_n', count: 53 } }, 1, 4)).toThrow(InvalidRecurrenceRule);
    expect(() => expand({ ...base, frequency: 'monthly_by_weekday_position', ends: { kind: 'never' } }, 1, 4)).toThrow(InvalidRecurrenceRule);
    expect(() => expand({ ...base, localTime: '25:00', ends: { kind: 'never' } }, 1, 4)).toThrow(InvalidRecurrenceRule);
    expect(() => expand({ ...base, ends: { kind: 'on_date', date: '2026-11-30' } }, 1, 4)).toThrow(InvalidRecurrenceRule);
  });
});

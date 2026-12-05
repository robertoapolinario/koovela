import { describe, expect, it } from 'vitest';
import { intersectIntervals, localDateTimeToUtc, subtractIntervals, weekdayIsoOf } from './tz.ts';

describe('conversão IANA <-> UTC e interseção/subtração de intervalos (T005)', () => {
  it('converte data e hora local de America/Sao_Paulo (-03:00) e America/Manaus (-04:00) para UTC', () => {
    expect(localDateTimeToUtc('2026-07-06', '09:00', 'America/Sao_Paulo').toISOString()).toBe('2026-07-06T12:00:00.000Z');
    expect(localDateTimeToUtc('2026-07-06', '09:00', 'America/Manaus').toISOString()).toBe('2026-07-06T13:00:00.000Z');
    expect(weekdayIsoOf('2026-07-06')).toBe(1);
    expect(weekdayIsoOf('2026-07-12')).toBe(7);
  });

  it('trata transição de horário de verão em Europe/London sem estourar nem perder offset', () => {
    // Último domingo de março (2026-03-29) muda de +00:00 para +01:00; 10:00 local = 09:00Z
    expect(localDateTimeToUtc('2026-03-29', '10:00', 'Europe/London').toISOString()).toBe('2026-03-29T09:00:00.000Z');
    // Dia anterior (2026-03-28) ainda em +00:00; 10:00 local = 10:00Z
    expect(localDateTimeToUtc('2026-03-28', '10:00', 'Europe/London').toISOString()).toBe('2026-03-28T10:00:00.000Z');
  });

  it('calcula interseção de intervalos e subtração de folgas em UTC', () => {
    const t = (h: string) => new Date(`2026-07-06T${h}:00.000Z`);
    const branch = [{ start: t('12:00'), end: t('21:00') }];
    const schedule = [{ start: t('11:00'), end: t('22:00') }];
    const inter = intersectIntervals(schedule, branch);
    expect(inter.map((x) => [x.start.toISOString(), x.end.toISOString()])).toEqual([
      ['2026-07-06T12:00:00.000Z', '2026-07-06T21:00:00.000Z'],
    ]);
    const final = subtractIntervals(inter, [{ start: t('15:00'), end: t('16:00') }]);
    expect(final.map((x) => [x.start.toISOString(), x.end.toISOString()])).toEqual([
      ['2026-07-06T12:00:00.000Z', '2026-07-06T15:00:00.000Z'],
      ['2026-07-06T16:00:00.000Z', '2026-07-06T21:00:00.000Z'],
    ]);
  });
});

import { describe, expect, it } from 'vitest';
import { formatAverage, formatReviewDay, formatServiceMonth } from './reviews.ts';

describe('textos das avaliações públicas', () => {
  it.each([[4.9, '4,9'], [5, '5,0'], [1, '1,0']])('nota %s', (average, text) => {
    expect(formatAverage(average)).toBe(text);
  });

  it.each([['2026-11', 'nov 2026'], ['2027-01', 'jan 2027'], ['2026-12', 'dez 2026']])('mês %s', (month, text) => {
    expect(formatServiceMonth(month)).toBe(text);
  });

  it('dia da avaliação no fuso da filial, com ou sem a hora', () => {
    expect(formatReviewDay('2026-11-29T01:20:00Z')).toBe('28 nov');
    expect(formatReviewDay('2026-11-29T01:20:00Z', { time: true })).toBe('28 nov, 22:20');
    expect(formatReviewDay('2026-11-29T01:20:00Z', { time: true, timeZone: 'America/Manaus' })).toBe('28 nov, 21:20');
  });
});

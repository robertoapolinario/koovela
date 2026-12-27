import { expect, it } from 'vitest';
import { daysLate, formatDeadline } from './reviews.ts';

it.each([['2026-12-01T14:00:00Z', '1º dez'], ['2026-12-03T02:00:00Z', '2 dez'], ['2026-12-11T14:00:00Z', '11 dez']])('prazo %s, no horário de Brasília', (iso, text) => {
  expect(formatDeadline(iso)).toBe(text);
});

it('conta o atraso em dias começados', () => {
  const due = '2026-12-01T14:00:00Z';
  expect(daysLate(due, new Date('2026-12-01T13:59:00Z'))).toBe(0);
  expect(daysLate(due, new Date('2026-12-01T14:01:00Z'))).toBe(1);
  expect(daysLate(due, new Date('2026-12-03T14:01:00Z'))).toBe(3);
});

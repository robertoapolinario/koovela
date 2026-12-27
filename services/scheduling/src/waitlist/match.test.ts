import { expect, it } from 'vitest';
import { slotMatches, type WaitlistWish } from './match.ts';

const TZ = 'America/Sao_Paulo';
const wish = (over: Partial<WaitlistWish> = {}): WaitlistWish => ({ professionalId: null, periodFrom: '2026-08-03', periodTo: '2026-08-04', dayWindow: null, ...over });
const at = (iso: string, professionalId = 'ana') => ({ start: new Date(iso), professionalId });

it('período e faixa valem no fuso da filial, com as duas pontas inclusas', () => {
  // 1h em UTC do dia 5 ainda é 22h do dia 4 em São Paulo.
  expect(slotMatches(wish(), at('2026-08-05T01:00:00Z'), TZ)).toBe(true);
  expect(slotMatches(wish(), at('2026-08-05T03:00:00Z'), TZ)).toBe(false);
  expect(slotMatches(wish(), at('2026-08-03T02:59:00Z'), TZ)).toBe(false);
  const morning = wish({ dayWindow: { from: '08:00', to: '12:00' } });
  expect(['10:59', '11:00', '15:00', '15:01'].map((t) => slotMatches(morning, at(`2026-08-03T${t}:00Z`), TZ))).toEqual([false, true, true, false]);
});

it('horário específico só aceita aquele início; profissional escolhido só aceita ele', () => {
  const exact = wish({ dayWindow: { from: '14:30', to: '14:30' } });
  expect(slotMatches(exact, at('2026-08-03T17:30:00Z'), TZ)).toBe(true);
  expect(slotMatches(exact, at('2026-08-03T17:45:00Z'), TZ)).toBe(false);
  expect(slotMatches(wish({ professionalId: 'bia' }), at('2026-08-03T15:00:00Z'), TZ)).toBe(false);
  expect(slotMatches(wish({ professionalId: 'ana' }), at('2026-08-03T15:00:00Z'), TZ)).toBe(true);
});

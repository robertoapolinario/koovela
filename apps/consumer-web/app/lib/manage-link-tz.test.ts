import { describe, expect, it } from 'vitest';
import { localDateTimeToIsoWithZone } from './manage-link-tz.ts';

describe('localDateTimeToIsoWithZone (W30)', () => {
  it('interpreta datetime-local no fuso do agendamento (America/Sao_Paulo = UTC-3), não no fuso do aparelho', () => {
    expect(localDateTimeToIsoWithZone('2026-12-21T15:00', 'America/Sao_Paulo')).toBe('2026-12-21T18:00:00.000Z');
  });

  it('funciona para outros fusos IANA (America/Manaus = UTC-4 e Europe/Lisbon = UTC+0 no inverno)', () => {
    expect(localDateTimeToIsoWithZone('2026-12-21T15:00', 'America/Manaus')).toBe('2026-12-21T19:00:00.000Z');
    expect(localDateTimeToIsoWithZone('2026-12-21T15:00', 'Europe/Lisbon')).toBe('2026-12-21T15:00:00.000Z');
  });
});

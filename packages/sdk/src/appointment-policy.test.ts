import { describe, expect, it } from 'vitest';
import { policyNoticeKey } from './appointment-policy.ts';

const NOW = Date.parse('2026-08-03T12:00:00.000Z');
const appt = (can_cancel: boolean, can_reschedule: boolean, over = {}) => ({
  state: 'CONFIRMADO',
  start_at: '2026-08-03T15:00:00.000Z',
  establishment_unavailable: false,
  policy_consequences: { can_cancel, can_reschedule },
  ...over,
});

describe('aviso da política no detalhe do agendamento (010 US3)', () => {
  it('explica só o que a política tirou', () => {
    expect(policyNoticeKey(appt(true, true), NOW)).toBeNull();
    expect(policyNoticeKey(appt(true, false), NOW)).toBe('appointments.policy_no_reschedule');
    expect(policyNoticeKey(appt(false, false), NOW)).toBe('appointments.policy_no_cancel');
  });
  it('não aparece em agendamento passado, encerrado ou de negócio indisponível', () => {
    expect(policyNoticeKey(appt(false, false, { start_at: '2026-08-01T15:00:00.000Z' }), NOW)).toBeNull();
    expect(policyNoticeKey(appt(false, false, { state: 'CONCLUIDO' }), NOW)).toBeNull();
    expect(policyNoticeKey(appt(true, false, { establishment_unavailable: true }), NOW)).toBeNull();
  });
});

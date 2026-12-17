import { describe, expect, it } from 'vitest';
import { toInput } from './policy.tsx';

/** P19 (spec 010 US1): o formulário só vira PolicyInput com todos os campos válidos e mantém o resto da versão vigente. */
const BUSINESS = '0190f0a1-0000-7000-8000-00000000000b';
const form = { free_cancel_hours: '24', free_reschedule_hours: '12', late_cancel_fee_pct: '50', no_show_fee_pct: '100', grace_minutes: '15', fee_form: 'record_only' as const };
const base = {
  number: 3,
  status: 'active' as const,
  valid_from: '2026-12-01T12:00:00.000Z',
  free_cancel_hours: 48,
  free_reschedule_hours: 24,
  reschedule_limit: 2,
  late_cancel_fee_pct: 30,
  no_show_fee_pct: 80,
  grace_minutes: 10,
  block_app_cancel_outside_window: true,
  fee_form: 'retain_deposit' as const,
  deposit_kind: 'percent' as const,
  deposit_value: 20,
  deposit_payment_minutes: 15,
  require_deposit_after_no_shows: 2,
  service_deposit_modes: [],
  exceptions: [],
};

describe('toInput', () => {
  it('converte os campos em números e usa o negócio atual', () => {
    expect(toInput(BUSINESS, form, null)).toEqual({ business_id: BUSINESS, free_cancel_hours: 24, free_reschedule_hours: 12, late_cancel_fee_pct: 50, no_show_fee_pct: 100, grace_minutes: 15, fee_form: 'record_only' });
  });

  it('mantém depósito, limite de remarcação, bloqueio e exceções da versão vigente', () => {
    expect(toInput(BUSINESS, form, base)).toMatchObject({
      reschedule_limit: 2,
      block_app_cancel_outside_window: true,
      deposit: { kind: 'percent', value: 20, payment_minutes: 15 },
      require_deposit_after_no_shows: 2,
    });
  });

  it.each([
    ['vazio', { free_cancel_hours: '' }],
    ['fora do intervalo', { grace_minutes: '4' }],
    ['acima de 100%', { no_show_fee_pct: '101' }],
    ['decimal', { late_cancel_fee_pct: '10.5' }],
    ['sem forma de multa', { fee_form: '' as const }],
  ])('recusa campo %s', (_, patch) => {
    expect(toInput(BUSINESS, { ...form, ...patch }, null)).toBeUndefined();
  });
});

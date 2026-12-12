import { describe, expect, it } from 'vitest';
import { renderPolicyDisplayText } from './display-text.ts';

describe('policy versions & display text (T005)', () => {
  it('gera texto determinístico e SHA-256 para beleza', () => {
    const r1 = renderPolicyDisplayText({
      free_cancel_hours: 24,
      free_reschedule_hours: 12,
      reschedule_limit: 2,
      late_cancel_fee_pct: 50,
      no_show_fee_pct: 100,
      grace_minutes: 15,
      fee_form: 'retain_deposit',
      example_price_cents: 100_00n,
    });
    const r2 = renderPolicyDisplayText({
      free_cancel_hours: 24,
      free_reschedule_hours: 12,
      reschedule_limit: 2,
      late_cancel_fee_pct: 50,
      no_show_fee_pct: 100,
      grace_minutes: 15,
      fee_form: 'retain_deposit',
      example_price_cents: 100_00n,
    });
    expect(r1.display_text).toBe(r2.display_text);
    expect(r1.display_text_sha256).toBe(r2.display_text_sha256);
    expect(r1.display_text).toContain('Cancelamento gratuito até 24h');
    expect(r1.display_text).toContain('R$ 50,00');
  });

  it('em saúde (D48) não exibe preço de serviço, apenas o sinal quando configurado', () => {
    const r = renderPolicyDisplayText({
      free_cancel_hours: 24,
      free_reschedule_hours: 24,
      reschedule_limit: null,
      late_cancel_fee_pct: 0,
      no_show_fee_pct: 0,
      grace_minutes: 15,
      fee_form: 'retain_deposit',
      is_health: true,
      health_deposit_cents: 30_00n,
    });
    expect(r.display_text).toContain('Sinal de R$ 30,00');
    expect(r.display_text).not.toContain('%');
  });
});

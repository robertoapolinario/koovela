import { describe, expect, it } from 'vitest';
import { withFlag } from '@koovela/testing/with-flag';
import { isCheckoutAvailable, tokenizeCardInPsp } from '../app/payments/psp-tokenize.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/**
 * Spec 012 (T027 / T060): valida o comportamento do checkout atrás das flags `payments.checkout_kill`
 * e `payments.enabled` (ligada e desligada) e garante que a tokenização client-side nunca expõe PAN/CVV.
 */
withFlag('payments.checkout_kill', [true, false], (on) => {
  it(on ? 'permite checkout quando kill-switch está ligado' : 'bloqueia checkout quando kill-switch está desligado', () => {
    expect(isCheckoutAvailable({ paymentsEnabled: true, checkoutKill: on })).toBe(on);
  });
});

withFlag('payments.enabled', [true, false], (on) => {
  it(on ? 'habilita checkout quando payments.enabled está ligada' : 'desabilita checkout quando payments.enabled está desligada', () => {
    expect(isCheckoutAvailable({ paymentsEnabled: on, checkoutKill: true })).toBe(on);
  });
});

describe('tokenizeCardInPsp (REQ-PAG-003)', () => {
  it('gera card_token opaco sem incluir PAN ou CVV no resultado', async () => {
    const pan = '4111 1111 1111 4242';
    const cvv = '737';
    const res = await tokenizeCardInPsp({
      number: pan,
      holderName: 'Maria Silva',
      expiry: '12/30',
      cvv,
    });

    expect(res.card_token).toMatch(/^tok_fake_visa_4242_/);
    expect(res.brand).toBe('Visa');
    expect(res.last4).toBe('4242');
    expect(res.exp_month).toBe(12);
    expect(res.exp_year).toBe(2030);

    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('4111111111114242');
    expect(serialized).not.toContain(cvv);
  });

  it('retorna tok_refuse para cartão de teste de recusa (final 0002)', async () => {
    const res = await tokenizeCardInPsp({
      number: '5500 0000 0000 0002',
      holderName: 'Maria Silva',
      expiry: '10/29',
      cvv: '123',
    });

    expect(res.card_token).toBe('tok_refuse');
    expect(res.brand).toBe('Mastercard');
  });

  it('rejeita número de cartão inválido antes de chamar qualquer API', async () => {
    await expect(
      tokenizeCardInPsp({
        number: '123',
        holderName: 'Maria Silva',
        expiry: '12/30',
        cvv: '123',
      }),
    ).rejects.toThrow('payments.invalid_card_number');
  });
});

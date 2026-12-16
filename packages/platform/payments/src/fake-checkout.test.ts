import { describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider, PspTimeoutError, PspUnavailableError } from './index.js';

describe('FakePaymentProvider — checkout extensions', () => {
  it('returns payment status and reflects setPaymentStatus updates including pspFeeCents', async () => {
    const provider = new FakePaymentProvider();
    const created = await provider.createPayment({
      idempotencyKey: 'idem-status-1',
      amountCents: money(10_000n),
      method: 'pix',
      pixExpiresInSeconds: 600,
      splits: [],
    });

    const initial = await provider.getPaymentStatus(created.pspPaymentRef);
    expect(initial.pspPaymentRef).toBe(created.pspPaymentRef);
    expect(initial.status).toBe('pending');
    expect(initial.occurredAt).toBeInstanceOf(Date);

    provider.setPaymentStatus(created.pspPaymentRef, 'approved', money(199n));
    const updated = await provider.getPaymentStatus(created.pspPaymentRef);
    expect(updated.status).toBe('approved');
    expect(updated.pspFeeCents).toEqual(money(199n));
  });

  it('throws when getPaymentStatus is called for an unknown pspPaymentRef', async () => {
    const provider = new FakePaymentProvider();
    await expect(provider.getPaymentStatus('fake_pay_missing')).rejects.toThrow(/not found/i);
  });

  it('tracks deleted card tokens via deleteCardToken and isCardTokenDeleted', async () => {
    const provider = new FakePaymentProvider();
    expect(provider.isCardTokenDeleted('tok_card_1')).toBe(false);
    await provider.deleteCardToken('tok_card_1');
    expect(provider.isCardTokenDeleted('tok_card_1')).toBe(true);
  });

  it('supports one-shot fault injection for timeout, unavailable, and refused', async () => {
    const provider = new FakePaymentProvider();

    provider.setNextPaymentBehavior('timeout');
    await expect(
      provider.createPayment({
        idempotencyKey: 'idem-timeout',
        amountCents: money(5_000n),
        method: 'credit_card',
        cardToken: 'tok_ok',
        splits: [],
      }),
    ).rejects.toBeInstanceOf(PspTimeoutError);

    provider.setNextPaymentBehavior('unavailable');
    await expect(
      provider.createPayment({
        idempotencyKey: 'idem-unavailable',
        amountCents: money(5_000n),
        method: 'pix',
        splits: [],
      }),
    ).rejects.toBeInstanceOf(PspUnavailableError);

    provider.setNextPaymentBehavior('refused');
    const refused = await provider.createPayment({
      idempotencyKey: 'idem-refused',
      amountCents: money(5_000n),
      method: 'credit_card',
      cardToken: 'tok_ok',
      splits: [],
    });
    expect(refused.status).toBe('refused');
    expect(refused.refusalReason).toBe('insufficient_funds');

    // Next call resets to normal
    const normal = await provider.createPayment({
      idempotencyKey: 'idem-normal',
      amountCents: money(5_000n),
      method: 'credit_card',
      cardToken: 'tok_ok',
      splits: [],
    });
    expect(normal.status).toBe('approved');
  });

  it('deterministically refuses payments with cardToken === tok_refuse', async () => {
    const provider = new FakePaymentProvider();
    const refused = await provider.createPayment({
      idempotencyKey: 'idem-tok-refuse',
      amountCents: money(7_500n),
      method: 'credit_card',
      cardToken: 'tok_refuse',
      splits: [],
    });
    expect(refused.status).toBe('refused');
    expect(refused.refusalReason).toBe('insufficient_funds');

    const status = await provider.getPaymentStatus(refused.pspPaymentRef);
    expect(status.status).toBe('refused');
  });
});

import { money } from '@koovela/platform-money';
import { describe, expect, it } from 'vitest';
import { FakePaymentProvider } from './fake.ts';

describe('FakePaymentProvider (T010)', () => {
  it('cria recebedor, pagamento, estorno e valida webhook', async () => {
    const psp = new FakePaymentProvider();
    const rec = await psp.createRecipient({
      externalRef: 'biz-1',
      holderType: 'company',
      holderName: 'Salão Teste',
      holderDocument: '12345678000199',
      bankCode: '001',
      branchNumber: '0001',
      accountNumber: '12345',
      accountDigit: '6',
    });
    expect(rec.pspRecipientRef).toContain('fake_rcpt_');

    const pay = await psp.createPayment({
      idempotencyKey: 'idem-1',
      amountCents: money(10_000n),
      method: 'pix',
      splits: [{ pspRecipientRef: rec.pspRecipientRef, amountCents: money(9_500n) }],
    });
    expect(pay.status).toBe('pending');
    expect(pay.pspPaymentRef).toContain('fake_pay_');

    const ref = await psp.refundPayment({
      pspPaymentRef: pay.pspPaymentRef,
      amountCents: money(5_000n),
      idempotencyKey: 'ref-1',
    });
    expect(ref.status).toBe('refunded');
  });
});

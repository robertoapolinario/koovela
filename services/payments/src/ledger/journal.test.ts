import { describe, expect, it } from 'vitest';
import type { Money } from '@koovela/platform-money';
import { buildJournalEntry, JournalImbalanceError } from './journal.js';

const m = (cents: bigint): Money => cents as unknown as Money;

describe('Double-entry financial ledger (REQ-PAG-055)', () => {
  it('accepts balanced postings whose sum is zero', () => {
    const entry = buildJournalEntry({
      kind: 'payment_approved',
      referenceId: 'pay_001',
      postings: [
        { accountCode: 'psp_receivable', amountCents: m(10000n) },
        { accountCode: 'merchant_payable', amountCents: m(-9000n) },
        { accountCode: 'koovela_fee_revenue', amountCents: m(-1000n) },
      ],
    });

    const sum = entry.postings.reduce((acc, p) => acc + (p.amountCents as unknown as bigint), 0n);
    expect(sum).toBe(0n);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(Object.isFrozen(entry.postings)).toBe(true);
  });

  it('rejects unbalanced postings whose sum is not zero', () => {
    expect(() =>
      buildJournalEntry({
        kind: 'payment_approved',
        referenceId: 'pay_002',
        postings: [
          { accountCode: 'psp_receivable', amountCents: m(10000n) },
          { accountCode: 'merchant_payable', amountCents: m(-9000n) },
        ],
      }),
    ).toThrow(JournalImbalanceError);
  });

  it('rejects empty postings', () => {
    expect(() =>
      buildJournalEntry({
        kind: 'payment_approved',
        referenceId: 'pay_003',
        postings: [],
      }),
    ).toThrow(JournalImbalanceError);
  });
});

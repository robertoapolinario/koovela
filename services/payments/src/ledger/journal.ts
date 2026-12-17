import type { Money } from '@koovela/platform-money';

export type JournalKind =
  | 'payment_approved'
  | 'refund_settled'
  | 'chargeback_opened'
  | 'chargeback_won'
  | 'chargeback_lost'
  | 'onsite_recorded'
  | 'onsite_voided'
  | 'fee_settled';

export type AccountCode =
  | 'psp_receivable'
  | 'merchant_payable'
  | 'professional_payable'
  | 'professional_pending'
  | 'koovela_fee_revenue'
  | 'refund_payable'
  | 'chargeback_reserve'
  | 'chargeback_loss'
  | 'payee_payout_debt'
  | 'onsite_cash';

export interface PostingInput {
  readonly accountCode: AccountCode;
  readonly amountCents: Money;
  readonly payeeId?: string;
}

export interface JournalEntryInput {
  readonly kind: JournalKind;
  readonly referenceId: string;
  readonly postings: readonly PostingInput[];
}

export interface ImmutableJournalEntry {
  readonly kind: JournalKind;
  readonly referenceId: string;
  readonly postings: readonly PostingInput[];
}

export class JournalImbalanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalImbalanceError';
  }
}

export function buildJournalEntry(input: JournalEntryInput): ImmutableJournalEntry {
  if (input.postings.length === 0) {
    throw new JournalImbalanceError('Journal entry must have at least one posting');
  }

  let sum = 0n;
  for (const posting of input.postings) {
    if (typeof posting.amountCents !== 'bigint') {
      throw new JournalImbalanceError(
        `Posting amountCents must be Money (bigint), got ${typeof posting.amountCents}`,
      );
    }
    sum += posting.amountCents;
  }

  if (sum !== 0n) {
    throw new JournalImbalanceError(
      `Journal entry "${input.kind}" (${input.referenceId}) is unbalanced: sum=${sum}`,
    );
  }

  const frozenPostings = Object.freeze(input.postings.map((p) => Object.freeze({ ...p })));
  return Object.freeze({
    kind: input.kind,
    referenceId: input.referenceId,
    postings: frozenPostings,
  });
}

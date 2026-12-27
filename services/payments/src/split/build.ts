import { randomUUID } from 'node:crypto';
import {
  computeComboStepSplits,
  computeSplit,
  SplitExceedsNetError,
  type SplitPart,
  type SplitPartStatus,
  type SplitParty,
} from '@koovela/domain-split';
import type { Money } from '@koovela/platform-money';
import type { Kysely } from 'kysely';
import { buildJournalEntry, type AccountCode, type PostingInput } from '../ledger/journal.ts';
import { extractMoneyCents, persistJournalEntry } from '../ledger/persist.ts';

/** Comissão de uma etapa do atendimento já na proporção do pagamento, com a regra que a definiu. */
export interface CommissionStep {
  readonly stepIndex: number;
  readonly servicePriceCents: bigint;
  readonly discountShareCents: bigint;
  readonly commissionCents: bigint;
  readonly commissionRuleVersionId: string;
}

export type MoneyLike = Money | bigint;

export class MutuallyExclusiveDiscountError extends Error {
  constructor() {
    super('Loyalty discount and campaign discount are mutually exclusive on the same appointment');
    this.name = 'MutuallyExclusiveDiscountError';
  }
}

export interface BuildSplitInput {
  readonly paymentId: string;
  readonly grossCents: MoneyLike;
  readonly pspFeeCents: MoneyLike;
  readonly feeConfigVersionId: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: MoneyLike;
  readonly idleFeeBps?: number | undefined;
  readonly professionalId?: string | null | undefined;
  readonly professionalHasActivePayee?: boolean | undefined;
  readonly commissionCents?: MoneyLike | undefined;
  readonly commissionRuleVersionId?: string | null | undefined;
  /** Comissão por etapa congelada no checkout (T023); quando presente, vale no lugar de `commissionCents`. */
  readonly commissionSteps?: readonly CommissionStep[] | undefined;
  readonly isHealthVertical?: boolean | undefined;
  readonly businessPayeeId: string;
  readonly professionalPayeeId?: string | null | undefined;
  readonly loyaltyDiscountCents?: MoneyLike | undefined;
  readonly campaignDiscountCents?: MoneyLike | undefined;
  readonly onSplitOverflowAlert?: ((info: {
    readonly paymentId: string;
    readonly netCents: bigint;
    readonly requiredCents: bigint;
  }) => void) | undefined;
}

export interface PersistedSplitPart {
  readonly id: string;
  readonly splitId: string;
  readonly party: SplitParty;
  readonly payeeId: string | null;
  readonly amountCents: bigint;
  readonly status: SplitPartStatus;
  readonly professionalId?: string | null | undefined;
  readonly stepIndex?: number | undefined;
  readonly commissionRuleVersionId?: string | null | undefined;
}

export interface BuildSplitResult {
  readonly splitId: string | null;
  readonly journalId: string | null;
  readonly netCents: bigint;
  readonly parts: readonly PersistedSplitPart[];
  readonly zeroAmount: boolean;
}

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_BAD_FIELD_ERROR' || rec.errno === 1054) return true;
  if (rec.cause && rec.cause !== err) return isMissingColumnError(rec.cause);
  return false;
}

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

function asBigIntMoney(cents: bigint): Money {
  return cents as unknown as Money;
}

/**
 * Validates [D17] discount mutual exclusivity (campaign vs loyalty) and computes the commission
 * calculation base (full price or discounted price) and consumer charged amount.
 */
export function resolveDiscountBase(input: {
  readonly fullPriceCents: MoneyLike;
  readonly loyaltyDiscountCents?: MoneyLike | undefined;
  readonly campaignDiscountCents?: MoneyLike | undefined;
  readonly commissionBase: 'full' | 'discounted';
}): {
  readonly chargedCents: bigint;
  readonly discountCents: bigint;
  readonly commissionBaseCents: bigint;
} {
  const full = extractMoneyCents(input.fullPriceCents);
  const loyalty = input.loyaltyDiscountCents !== undefined ? extractMoneyCents(input.loyaltyDiscountCents) : 0n;
  const campaign = input.campaignDiscountCents !== undefined ? extractMoneyCents(input.campaignDiscountCents) : 0n;

  if (loyalty < 0n || campaign < 0n || full < 0n) {
    throw new RangeError('Price and discount amounts must be non-negative');
  }
  if (loyalty > 0n && campaign > 0n) {
    throw new MutuallyExclusiveDiscountError();
  }

  const discountCents = loyalty > 0n ? loyalty : campaign;
  if (discountCents > full) {
    throw new RangeError(`Discount (${discountCents}) cannot exceed full price (${full})`);
  }

  const chargedCents = full - discountCents;
  const commissionBaseCents = input.commissionBase === 'full' ? full : chargedCents;
  return { chargedCents, discountCents, commissionBaseCents };
}

function resolvePersistedPayeeId(part: SplitPart): string | null {
  if (part.party === 'professional' && part.status === 'pending_professional') {
    return part.professionalId && part.professionalId.length <= 26 ? part.professionalId : null;
  }
  return part.payeeId;
}

function accountForSplitPart(part: SplitPart): AccountCode {
  switch (part.party) {
    case 'business':
      return 'merchant_payable';
    case 'koovela_take':
    case 'koovela_booking_fee':
    case 'koovela_idle_fee':
      return 'koovela_fee_revenue';
    case 'professional':
      return part.status === 'settled' ? 'professional_payable' : 'professional_pending';
  }
}

export async function persistComputedSplit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  params: {
    readonly paymentId: string;
    readonly feeConfigVersionId: string;
    readonly commissionRuleVersionId?: string | null | undefined;
    readonly netCents: bigint;
    readonly parts: readonly SplitPart[];
  },
): Promise<BuildSplitResult> {
  const splitId = generateId('spl');

  const legacyCommissionVersionId =
    params.commissionRuleVersionId && params.commissionRuleVersionId.length <= 26
      ? params.commissionRuleVersionId
      : null;

  await trx
    .insertInto('payments_split')
    .values({
      id: splitId,
      payment_id: params.paymentId,
      fee_config_version_id: params.feeConfigVersionId,
      commission_version_id: legacyCommissionVersionId,
      net_cents: params.netCents.toString(),
    })
    .execute();

  const persistedParts: PersistedSplitPart[] = [];
  const postings: PostingInput[] = [
    {
      accountCode: 'psp_receivable',
      amountCents: asBigIntMoney(params.netCents),
    },
  ];

  for (const part of params.parts) {
    const partId = generateId('spp');
    const storedPayeeId = resolvePersistedPayeeId(part);

    try {
      await trx
        .insertInto('payments_split_part')
        .values({
          id: partId,
          split_id: splitId,
          party: part.party,
          payee_id: storedPayeeId,
          amount_cents: part.amountCents.toString(),
          status: part.status,
          professional_id: part.professionalId ?? null,
          step_index: part.stepIndex ?? null,
          commission_rule_version_id: part.commissionRuleVersionId ?? null,
        })
        .execute();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      await trx
        .insertInto('payments_split_part')
        .values({
          id: partId,
          split_id: splitId,
          party: part.party,
          payee_id: storedPayeeId,
          amount_cents: part.amountCents.toString(),
          status: part.status,
        })
        .execute();
    }

    persistedParts.push(
      Object.freeze({
        id: partId,
        splitId,
        party: part.party,
        payeeId: storedPayeeId,
        amountCents: part.amountCents,
        status: part.status,
        professionalId: part.professionalId ?? null,
        ...(part.stepIndex !== undefined ? { stepIndex: part.stepIndex } : {}),
        ...(part.commissionRuleVersionId !== undefined
          ? { commissionRuleVersionId: part.commissionRuleVersionId }
          : {}),
      }),
    );

    if (part.amountCents > 0n) {
      postings.push({
        accountCode: accountForSplitPart(part),
        amountCents: asBigIntMoney(-part.amountCents),
        ...(storedPayeeId ? { payeeId: storedPayeeId } : {}),
      });
    }
  }

  // Ensure balanced journal entry even when netCents === 0n (grossCents === pspFeeCents)
  if (postings.length === 1 && params.netCents === 0n) {
    postings.push({
      accountCode: 'merchant_payable',
      amountCents: asBigIntMoney(0n),
    });
  }

  const journalEntry = buildJournalEntry({
    kind: 'payment_approved',
    referenceId: params.paymentId,
    postings,
  });

  const journalId = await persistJournalEntry(trx, journalEntry);

  return Object.freeze({
    splitId,
    journalId,
    netCents: params.netCents,
    parts: Object.freeze(persistedParts),
    zeroAmount: false,
  });
}

/**
 * Limita a comissão ao que sobra depois da taxa efetiva do PSP, conhecida só na aprovação. O consumidor já pagou,
 * então a aprovação não pode falhar por isso; a diferença vira ajuste no fechamento (REQ-FEC-023 da 018).
 */
function capCommission(steps: readonly CommissionStep[], availableCents: bigint): CommissionStep[] {
  let left = availableCents > 0n ? availableCents : 0n;
  return steps.map((step) => {
    const commissionCents = step.commissionCents < left ? step.commissionCents : left;
    left -= commissionCents;
    return { ...step, commissionCents };
  });
}

/**
 * Computes and persists the split (`payments_split`, `payments_split_part`) and balanced
 * double-entry journal postings (`payments_journal`, `payments_posting`) inside `trx` (T023).
 *
 * - Zero-value services (grossCents === 0n) produce no split and no journal entry.
 * - Uses actual `pspFeeCents` from webhook.
 * - Fails closed with `SplitExceedsNetError` if non-business parts exceed netCents.
 */
export async function buildAndPersistSplit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  input: BuildSplitInput,
): Promise<BuildSplitResult> {
  const loyalty = input.loyaltyDiscountCents !== undefined ? extractMoneyCents(input.loyaltyDiscountCents) : 0n;
  const campaign = input.campaignDiscountCents !== undefined ? extractMoneyCents(input.campaignDiscountCents) : 0n;
  if (loyalty > 0n && campaign > 0n) {
    throw new MutuallyExclusiveDiscountError();
  }

  const grossCents = extractMoneyCents(input.grossCents);
  const pspFeeCents = extractMoneyCents(input.pspFeeCents);
  const bookingFeeCents = extractMoneyCents(input.bookingFeeCents);
  const commissionCents =
    input.commissionCents !== undefined ? extractMoneyCents(input.commissionCents) : 0n;

  let computed;
  try {
    const base = {
      grossCents,
      pspFeeCents,
      takeRateBps: input.takeRateBps,
      bookingFeeCents,
      idleFeeBps: input.idleFeeBps ?? 0,
      isHealthVertical: Boolean(input.isHealthVertical),
      businessPayeeId: input.businessPayeeId,
    };
    const professional = {
      professionalPayeeId: input.professionalPayeeId ?? null,
      professionalHasActivePayee: Boolean(input.professionalHasActivePayee),
    };
    if (input.commissionSteps?.length && input.professionalId) {
      const professionalId = input.professionalId;
      const withoutCommission = computeSplit(base);
      const available = withoutCommission.parts.find((p) => p.party === 'business')?.amountCents ?? 0n;
      computed = computeComboStepSplits({
        ...base,
        steps: capCommission(input.commissionSteps, available).map((step) => ({
          ...step,
          ...professional,
          professionalId,
        })),
      });
    } else {
      computed = computeSplit({
        ...base,
        ...professional,
        commissionCents,
        professionalId: input.professionalId ?? null,
      });
    }
  } catch (err) {
    if (err instanceof SplitExceedsNetError) {
      input.onSplitOverflowAlert?.({
        paymentId: input.paymentId,
        netCents: err.netCents,
        requiredCents: err.requiredCents,
      });
    }
    throw err;
  }

  if (computed.zeroAmount) {
    return Object.freeze({
      splitId: null,
      journalId: null,
      netCents: 0n,
      parts: Object.freeze([]),
      zeroAmount: true,
    });
  }

  return persistComputedSplit(trx, {
    paymentId: input.paymentId,
    feeConfigVersionId: input.feeConfigVersionId,
    commissionRuleVersionId:
      input.commissionRuleVersionId ?? input.commissionSteps?.[0]?.commissionRuleVersionId ?? null,
    netCents: computed.netCents,
    parts: computed.parts,
  });
}

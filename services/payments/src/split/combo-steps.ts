import {
  computeComboStepSplits,
  SplitExceedsNetError,
  type ComboStepInput,
} from '@koovela/domain-split';
import type { Kysely } from 'kysely';
import { extractMoneyCents } from '../ledger/persist.ts';
import {
  persistComputedSplit,
  type BuildSplitResult,
  type MoneyLike,
} from './build.ts';

export interface ComboStepBuildInput {
  readonly stepIndex: number;
  readonly servicePriceCents: MoneyLike;
  readonly discountShareCents: MoneyLike;
  readonly professionalId: string;
  readonly professionalPayeeId?: string | null | undefined;
  readonly professionalHasActivePayee?: boolean | undefined;
  readonly commissionCents: MoneyLike;
  readonly commissionRuleVersionId?: string | null | undefined;
}

export interface BuildComboStepSplitInput {
  readonly paymentId: string;
  readonly grossCents: MoneyLike;
  readonly pspFeeCents: MoneyLike;
  readonly feeConfigVersionId: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: MoneyLike;
  readonly idleFeeBps?: number | undefined;
  readonly isHealthVertical?: boolean | undefined;
  readonly businessPayeeId: string;
  readonly steps: readonly ComboStepBuildInput[];
  readonly onSplitOverflowAlert?: ((info: {
    readonly paymentId: string;
    readonly netCents: bigint;
    readonly requiredCents: bigint;
  }) => void) | undefined;
}

/**
 * Builds and persists a combo-with-swap split (T069 / spec 030):
 * - One `professional` part per step using `discount_share_cents` and step `commission_rule_version_id`.
 * - Koovela parts floored to the cent, remainder to business.
 * - Σ parts === netCents, balanced double-entry journal entry persisted.
 */
export async function buildComboStepSplit(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  input: BuildComboStepSplitInput,
): Promise<BuildSplitResult> {
  const grossCents = extractMoneyCents(input.grossCents);
  const pspFeeCents = extractMoneyCents(input.pspFeeCents);
  const bookingFeeCents = extractMoneyCents(input.bookingFeeCents);

  const normalizedSteps: ComboStepInput[] = input.steps.map((step) => ({
    stepIndex: step.stepIndex,
    servicePriceCents: extractMoneyCents(step.servicePriceCents),
    discountShareCents: extractMoneyCents(step.discountShareCents),
    professionalId: step.professionalId,
    professionalPayeeId: step.professionalPayeeId ?? null,
    professionalHasActivePayee: Boolean(step.professionalHasActivePayee),
    commissionCents: extractMoneyCents(step.commissionCents),
    commissionRuleVersionId: step.commissionRuleVersionId ?? null,
  }));

  let computed;
  try {
    computed = computeComboStepSplits({
      grossCents,
      pspFeeCents,
      takeRateBps: input.takeRateBps,
      bookingFeeCents,
      idleFeeBps: input.idleFeeBps ?? 0,
      isHealthVertical: Boolean(input.isHealthVertical),
      businessPayeeId: input.businessPayeeId,
      steps: normalizedSteps,
    });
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

  const primaryRuleVersionId = normalizedSteps[0]?.commissionRuleVersionId ?? null;

  return persistComputedSplit(trx, {
    paymentId: input.paymentId,
    feeConfigVersionId: input.feeConfigVersionId,
    commissionRuleVersionId: primaryRuleVersionId,
    netCents: computed.netCents,
    parts: computed.parts,
  });
}

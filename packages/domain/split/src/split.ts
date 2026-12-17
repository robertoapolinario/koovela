export type SplitParty =
  | 'business'
  | 'koovela_take'
  | 'koovela_booking_fee'
  | 'koovela_idle_fee'
  | 'professional';

export type SplitPartStatus = 'settled' | 'pending_professional';

export interface SplitPart {
  readonly party: SplitParty;
  readonly payeeId: string | null;
  readonly amountCents: bigint;
  readonly status: SplitPartStatus;
  readonly professionalId?: string | null | undefined;
  readonly stepIndex?: number | undefined;
  readonly commissionRuleVersionId?: string | null | undefined;
}

export interface ComputeSplitInput {
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly takeRateBps: number;
  readonly bookingFeeCents: bigint;
  readonly idleFeeBps?: number | undefined;
  readonly commissionCents?: bigint | undefined;
  readonly isHealthVertical?: boolean | undefined;
  readonly businessPayeeId: string;
  readonly professionalId?: string | null | undefined;
  readonly professionalPayeeId?: string | null | undefined;
  readonly professionalHasActivePayee?: boolean | undefined;
}

export interface ComputeSplitResult {
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly netCents: bigint;
  readonly zeroAmount: boolean;
  readonly parts: readonly SplitPart[];
}

export interface ComboStepInput {
  readonly stepIndex: number;
  readonly servicePriceCents: bigint;
  readonly discountShareCents: bigint;
  readonly professionalId: string;
  readonly professionalPayeeId?: string | null | undefined;
  readonly professionalHasActivePayee?: boolean | undefined;
  readonly commissionCents: bigint;
  readonly commissionRuleVersionId?: string | null | undefined;
}

export interface ComputeComboStepSplitsInput {
  readonly grossCents: bigint;
  readonly pspFeeCents: bigint;
  readonly takeRateBps: number;
  readonly bookingFeeCents: bigint;
  readonly idleFeeBps?: number | undefined;
  readonly isHealthVertical?: boolean | undefined;
  readonly businessPayeeId: string;
  readonly steps: readonly ComboStepInput[];
}

export class SplitExceedsNetError extends Error {
  public readonly netCents: bigint;
  public readonly requiredCents: bigint;

  constructor(message: string, netCents: bigint, requiredCents: bigint) {
    super(message);
    this.name = 'SplitExceedsNetError';
    this.netCents = netCents;
    this.requiredCents = requiredCents;
  }
}

const BPS_DENOMINATOR = 10_000n;

function floorBps(amountCents: bigint, bps: number): bigint {
  return (amountCents * BigInt(bps)) / BPS_DENOMINATOR;
}

function assertValidBps(name: string, bps: number): void {
  if (!Number.isInteger(bps) || bps < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${bps}`);
  }
}

function assertBaseAmounts(
  grossCents: bigint,
  pspFeeCents: bigint,
  bookingFeeCents: bigint,
  takeRateBps: number,
  idleFeeBps: number,
): void {
  assertValidBps('takeRateBps', takeRateBps);
  assertValidBps('idleFeeBps', idleFeeBps);

  if (grossCents < 0n) {
    throw new SplitExceedsNetError(
      `Gross amount cannot be negative: ${grossCents}`,
      0n,
      grossCents,
    );
  }
  if (pspFeeCents < 0n) {
    throw new SplitExceedsNetError(
      `PSP fee cannot be negative: ${pspFeeCents}`,
      grossCents,
      pspFeeCents,
    );
  }
  if (pspFeeCents > grossCents) {
    throw new SplitExceedsNetError(
      `PSP fee (${pspFeeCents}) exceeds gross amount (${grossCents})`,
      grossCents - pspFeeCents,
      pspFeeCents,
    );
  }
  if (bookingFeeCents < 0n) {
    throw new SplitExceedsNetError(
      `Booking fee cannot be negative: ${bookingFeeCents}`,
      grossCents - pspFeeCents,
      bookingFeeCents,
    );
  }
}

function buildHealthSplit(
  grossCents: bigint,
  pspFeeCents: bigint,
  netCents: bigint,
  bookingFeeCents: bigint,
  businessPayeeId: string,
): ComputeSplitResult {
  if (bookingFeeCents > netCents) {
    throw new SplitExceedsNetError(
      `Health booking fee (${bookingFeeCents}) exceeds net amount (${netCents})`,
      netCents,
      bookingFeeCents,
    );
  }

  const businessAmount = netCents - bookingFeeCents;
  const parts: SplitPart[] = [];

  if (bookingFeeCents > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_booking_fee',
        payeeId: null,
        amountCents: bookingFeeCents,
        status: 'settled',
      }),
    );
  }

  parts.push(
    Object.freeze({
      party: 'business',
      payeeId: businessPayeeId,
      amountCents: businessAmount,
      status: 'settled',
    }),
  );

  return Object.freeze({
    grossCents,
    pspFeeCents,
    netCents,
    zeroAmount: false,
    parts: Object.freeze(parts),
  });
}

/**
 * Pure deterministic split calculation (research R5, REQ-PAG-040/041/042/043/046).
 *
 * Invariants:
 * - Zero-value service (grossCents === 0n) returns empty parts and zeroAmount: true.
 * - All percentage parts are floored to the integer cent; the remainder goes to business.
 * - Sum of all part amounts equals netCents = grossCents - pspFeeCents.
 * - No part is ever negative; fails closed with SplitExceedsNetError if non-business parts exceed netCents.
 * - Health vertical (REQ-PAG-046) splits only Koovela booking fee + business (no take rate, no idle fee, no professional).
 */
export function computeSplit(input: ComputeSplitInput): ComputeSplitResult {
  const idleFeeBps = input.idleFeeBps ?? 0;
  const commissionCents = input.commissionCents ?? 0n;

  assertBaseAmounts(
    input.grossCents,
    input.pspFeeCents,
    input.bookingFeeCents,
    input.takeRateBps,
    idleFeeBps,
  );

  if (commissionCents < 0n) {
    throw new SplitExceedsNetError(
      `Commission cannot be negative: ${commissionCents}`,
      input.grossCents - input.pspFeeCents,
      commissionCents,
    );
  }

  if (input.grossCents === 0n) {
    return Object.freeze({
      grossCents: 0n,
      pspFeeCents: 0n,
      netCents: 0n,
      zeroAmount: true,
      parts: Object.freeze([]),
    });
  }

  const netCents = input.grossCents - input.pspFeeCents;

  if (input.isHealthVertical) {
    return buildHealthSplit(
      input.grossCents,
      input.pspFeeCents,
      netCents,
      input.bookingFeeCents,
      input.businessPayeeId,
    );
  }

  const koovelaTake = floorBps(input.grossCents, input.takeRateBps);
  const koovelaBookingFee = input.bookingFeeCents;
  const koovelaIdleFee = floorBps(input.grossCents, idleFeeBps);

  const nonBusinessTotal = koovelaTake + koovelaBookingFee + koovelaIdleFee + commissionCents;
  if (nonBusinessTotal > netCents) {
    throw new SplitExceedsNetError(
      `Split non-business parts (${nonBusinessTotal}) exceed net amount (${netCents})`,
      netCents,
      nonBusinessTotal,
    );
  }

  const businessAmount = netCents - nonBusinessTotal;
  const parts: SplitPart[] = [];

  if (koovelaTake > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_take',
        payeeId: null,
        amountCents: koovelaTake,
        status: 'settled',
      }),
    );
  }

  if (koovelaBookingFee > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_booking_fee',
        payeeId: null,
        amountCents: koovelaBookingFee,
        status: 'settled',
      }),
    );
  }

  if (koovelaIdleFee > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_idle_fee',
        payeeId: null,
        amountCents: koovelaIdleFee,
        status: 'settled',
      }),
    );
  }

  if (commissionCents > 0n) {
    const hasActivePayee =
      Boolean(input.professionalHasActivePayee) && Boolean(input.professionalPayeeId);
    parts.push(
      Object.freeze({
        party: 'professional',
        payeeId: hasActivePayee ? (input.professionalPayeeId ?? null) : input.businessPayeeId,
        amountCents: commissionCents,
        status: hasActivePayee ? 'settled' : 'pending_professional',
        professionalId: input.professionalId ?? null,
      }),
    );
  }

  parts.push(
    Object.freeze({
      party: 'business',
      payeeId: input.businessPayeeId,
      amountCents: businessAmount,
      status: 'settled',
    }),
  );

  return Object.freeze({
    grossCents: input.grossCents,
    pspFeeCents: input.pspFeeCents,
    netCents,
    zeroAmount: false,
    parts: Object.freeze(parts),
  });
}

/**
 * Pure combo-with-swap split calculation (T069 / spec 030).
 * Produces one `professional` part per step using each step's commission and rule version,
 * with all Koovela parts floored and remainder assigned to business so Σ parts === netCents.
 */
export function computeComboStepSplits(input: ComputeComboStepSplitsInput): ComputeSplitResult {
  const idleFeeBps = input.idleFeeBps ?? 0;

  assertBaseAmounts(
    input.grossCents,
    input.pspFeeCents,
    input.bookingFeeCents,
    input.takeRateBps,
    idleFeeBps,
  );

  for (const step of input.steps) {
    if (step.servicePriceCents < 0n) {
      throw new SplitExceedsNetError(
        `Step ${step.stepIndex} servicePriceCents cannot be negative`,
        input.grossCents - input.pspFeeCents,
        step.servicePriceCents,
      );
    }
    if (step.discountShareCents < 0n || step.discountShareCents > step.servicePriceCents) {
      throw new SplitExceedsNetError(
        `Step ${step.stepIndex} discountShareCents (${step.discountShareCents}) is out of range [0, ${step.servicePriceCents}]`,
        input.grossCents - input.pspFeeCents,
        step.discountShareCents,
      );
    }
    if (step.commissionCents < 0n) {
      throw new SplitExceedsNetError(
        `Step ${step.stepIndex} commissionCents cannot be negative`,
        input.grossCents - input.pspFeeCents,
        step.commissionCents,
      );
    }
  }

  if (input.grossCents === 0n) {
    return Object.freeze({
      grossCents: 0n,
      pspFeeCents: 0n,
      netCents: 0n,
      zeroAmount: true,
      parts: Object.freeze([]),
    });
  }

  const netCents = input.grossCents - input.pspFeeCents;

  if (input.isHealthVertical) {
    return buildHealthSplit(
      input.grossCents,
      input.pspFeeCents,
      netCents,
      input.bookingFeeCents,
      input.businessPayeeId,
    );
  }

  const koovelaTake = floorBps(input.grossCents, input.takeRateBps);
  const koovelaBookingFee = input.bookingFeeCents;
  const koovelaIdleFee = floorBps(input.grossCents, idleFeeBps);

  let totalProfessional = 0n;
  for (const step of input.steps) {
    totalProfessional += step.commissionCents;
  }

  const nonBusinessTotal = koovelaTake + koovelaBookingFee + koovelaIdleFee + totalProfessional;
  if (nonBusinessTotal > netCents) {
    throw new SplitExceedsNetError(
      `Combo split non-business parts (${nonBusinessTotal}) exceed net amount (${netCents})`,
      netCents,
      nonBusinessTotal,
    );
  }

  const businessAmount = netCents - nonBusinessTotal;
  const parts: SplitPart[] = [];

  if (koovelaTake > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_take',
        payeeId: null,
        amountCents: koovelaTake,
        status: 'settled',
      }),
    );
  }

  if (koovelaBookingFee > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_booking_fee',
        payeeId: null,
        amountCents: koovelaBookingFee,
        status: 'settled',
      }),
    );
  }

  if (koovelaIdleFee > 0n) {
    parts.push(
      Object.freeze({
        party: 'koovela_idle_fee',
        payeeId: null,
        amountCents: koovelaIdleFee,
        status: 'settled',
      }),
    );
  }

  for (const step of input.steps) {
    if (step.commissionCents > 0n) {
      const hasActivePayee =
        Boolean(step.professionalHasActivePayee) && Boolean(step.professionalPayeeId);
      parts.push(
        Object.freeze({
          party: 'professional',
          payeeId: hasActivePayee ? (step.professionalPayeeId ?? null) : input.businessPayeeId,
          amountCents: step.commissionCents,
          status: hasActivePayee ? 'settled' : 'pending_professional',
          professionalId: step.professionalId,
          stepIndex: step.stepIndex,
          commissionRuleVersionId: step.commissionRuleVersionId ?? null,
        }),
      );
    }
  }

  parts.push(
    Object.freeze({
      party: 'business',
      payeeId: input.businessPayeeId,
      amountCents: businessAmount,
      status: 'settled',
    }),
  );

  return Object.freeze({
    grossCents: input.grossCents,
    pspFeeCents: input.pspFeeCents,
    netCents,
    zeroAmount: false,
    parts: Object.freeze(parts),
  });
}

/**
 * Computes proportional refund reversal of an existing split (REQ-PAG-050/051, T020).
 * Non-business parts are floored proportionally; business absorbs the remainder,
 * capped so no refunded part ever exceeds its original part or goes negative.
 */
export function computeProportionalRefundSplit(
  originalParts: readonly SplitPart[],
  refundCents: bigint,
): readonly SplitPart[] {
  if (refundCents < 0n) {
    throw new SplitExceedsNetError(`Refund amount cannot be negative: ${refundCents}`, 0n, refundCents);
  }

  let totalNet = 0n;
  for (const part of originalParts) {
    if (part.amountCents < 0n) {
      throw new SplitExceedsNetError(
        `Original split part cannot be negative: ${part.amountCents}`,
        0n,
        part.amountCents,
      );
    }
    totalNet += part.amountCents;
  }

  if (refundCents > totalNet) {
    throw new SplitExceedsNetError(
      `Refund amount (${refundCents}) exceeds original net (${totalNet})`,
      totalNet,
      refundCents,
    );
  }

  if (refundCents === 0n || originalParts.length === 0) {
    return Object.freeze([]);
  }

  if (refundCents === totalNet) {
    return Object.freeze(originalParts.map((p) => Object.freeze({ ...p })));
  }

  const businessIdx = originalParts.findIndex((p) => p.party === 'business');
  const allocated: bigint[] = originalParts.map((part) => (part.amountCents * refundCents) / totalNet);

  let allocatedSum = 0n;
  for (const amount of allocated) {
    allocatedSum += amount;
  }

  let remainder = refundCents - allocatedSum;

  // Assign remainder to business first (up to business original amount), then distribute any excess
  // 1 cent at a time to parts with remaining headroom (cannot exceed original amount).
  if (remainder > 0n && businessIdx >= 0) {
    const bizHeadroom = originalParts[businessIdx]!.amountCents - allocated[businessIdx]!;
    const take = remainder <= bizHeadroom ? remainder : bizHeadroom;
    allocated[businessIdx] = allocated[businessIdx]! + take;
    remainder -= take;
  }

  for (let i = 0; i < originalParts.length && remainder > 0n; i++) {
    if (i === businessIdx) continue;
    const headroom = originalParts[i]!.amountCents - allocated[i]!;
    if (headroom > 0n) {
      const take = remainder <= headroom ? remainder : headroom;
      allocated[i] = allocated[i]! + take;
      remainder -= take;
    }
  }

  return Object.freeze(
    originalParts.map((part, idx) =>
      Object.freeze({
        ...part,
        amountCents: allocated[idx]!,
      }),
    ),
  );
}

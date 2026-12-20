import type { Money } from '@koovela/platform-money';

export type FeeConfigStatus = 'pending_approval' | 'approved';

export interface FeeConfigVersion {
  readonly id: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: Money;
  readonly idleFeeBps: number;
  readonly validFrom: Date;
  readonly approvedByFirst: string;
  readonly approvedBySecond: string;
  readonly status?: FeeConfigStatus | undefined;
  readonly createdAt?: Date | undefined;
}

export class MissingFeeConfigError extends Error {
  constructor() {
    super('No active fee config version found for the requested timestamp');
    this.name = 'MissingFeeConfigError';
  }
}

export class DualApprovalRequiredError extends Error {
  constructor() {
    super('Fee config version requires two distinct approvers');
    this.name = 'DualApprovalRequiredError';
  }
}

function readBookingFeeCents(value: Money | bigint): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'object' && value !== null && 'cents' in value && typeof value.cents === 'bigint') {
    return value.cents;
  }
  return null;
}

export function isFeeConfigApproved(config: Pick<FeeConfigVersion, 'approvedByFirst' | 'approvedBySecond'>): boolean {
  const first = config.approvedByFirst.trim();
  const second = config.approvedBySecond.trim();
  return first.length > 0 && second.length > 0 && first !== second;
}

export function validateFeeConfigVersion(config: FeeConfigVersion): void {
  if (!config.approvedByFirst || !config.approvedBySecond) {
    throw new DualApprovalRequiredError();
  }
  if (config.approvedByFirst === config.approvedBySecond) {
    throw new DualApprovalRequiredError();
  }
  if (!Number.isInteger(config.takeRateBps) || config.takeRateBps < 0 || config.takeRateBps > 10_000) {
    throw new Error('takeRateBps must be an integer between 0 and 10000');
  }
  const bookingCents = readBookingFeeCents(config.bookingFeeCents);
  if (bookingCents === null || bookingCents < 0n) {
    throw new Error('bookingFeeCents must be a non-negative Money (bigint)');
  }
  if (!Number.isInteger(config.idleFeeBps) || config.idleFeeBps < 0 || config.idleFeeBps > 10_000) {
    throw new Error('idleFeeBps must be an integer between 0 and 10000');
  }
}

export function selectActiveFeeConfig(
  versions: readonly FeeConfigVersion[],
  at: Date,
): FeeConfigVersion {
  const eligible = versions
    .filter((v) => isFeeConfigApproved(v) && v.validFrom.getTime() <= at.getTime())
    .sort((a, b) => {
      const byValidFrom = b.validFrom.getTime() - a.validFrom.getTime();
      if (byValidFrom !== 0) return byValidFrom;
      const aCreated = a.createdAt?.getTime() ?? 0;
      const bCreated = b.createdAt?.getTime() ?? 0;
      return bCreated - aCreated;
    });

  const active = eligible[0];
  if (!active) {
    throw new MissingFeeConfigError();
  }
  return active;
}

import type { Money } from '@koovela/platform-money';

export interface FeeConfigVersion {
  readonly id: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: Money;
  readonly idleFeeBps: number;
  readonly validFrom: Date;
  readonly approvedByFirst: string;
  readonly approvedBySecond: string;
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

export function validateFeeConfigVersion(config: FeeConfigVersion): void {
  if (!config.approvedByFirst || !config.approvedBySecond) {
    throw new DualApprovalRequiredError();
  }
  if (config.approvedByFirst === config.approvedBySecond) {
    throw new DualApprovalRequiredError();
  }
  if (!Number.isInteger(config.takeRateBps) || config.takeRateBps < 0) {
    throw new Error('takeRateBps must be a non-negative integer');
  }
  if (typeof config.bookingFeeCents !== 'bigint' || config.bookingFeeCents < 0n) {
    throw new Error('bookingFeeCents must be a non-negative Money (bigint)');
  }
  if (!Number.isInteger(config.idleFeeBps) || config.idleFeeBps < 0) {
    throw new Error('idleFeeBps must be a non-negative integer');
  }
}

export function selectActiveFeeConfig(
  versions: readonly FeeConfigVersion[],
  at: Date,
): FeeConfigVersion {
  const eligible = versions
    .filter((v) => v.validFrom.getTime() <= at.getTime())
    .sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime());

  const active = eligible[0];
  if (!active) {
    throw new MissingFeeConfigError();
  }
  return active;
}

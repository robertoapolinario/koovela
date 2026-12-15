import { money } from '@koovela/platform-money';
import { describe, expect, it } from 'vitest';
import { DualApprovalRequiredError, MissingFeeConfigError, selectActiveFeeConfig, validateFeeConfigVersion } from './config.ts';

describe('fee config versioning (T013)', () => {
  it('exige aprovação dupla diferente', () => {
    expect(() =>
      validateFeeConfigVersion({
        id: 'cfg-1',
        takeRateBps: 500,
        bookingFeeCents: money(100n),
        idleFeeBps: 200,
        validFrom: new Date('2026-12-01T00:00:00Z'),
        approvedByFirst: 'admin-1',
        approvedBySecond: 'admin-1',
      }),
    ).toThrow(DualApprovalRequiredError);
  });

  it('falha fechado quando não há configuração vigente', () => {
    expect(() => selectActiveFeeConfig([], new Date())).toThrow(MissingFeeConfigError);
  });

  it('seleciona a versão vigente mais recente', () => {
    const v1 = {
      id: 'cfg-1',
      takeRateBps: 500,
      bookingFeeCents: money(100n),
      idleFeeBps: 200,
      validFrom: new Date('2026-12-01T00:00:00Z'),
      approvedByFirst: 'admin-1',
      approvedBySecond: 'admin-2',
    };
    const v2 = {
      id: 'cfg-2',
      takeRateBps: 600,
      bookingFeeCents: money(150n),
      idleFeeBps: 250,
      validFrom: new Date('2026-12-10T00:00:00Z'),
      approvedByFirst: 'admin-1',
      approvedBySecond: 'admin-2',
    };
    expect(selectActiveFeeConfig([v1, v2], new Date('2026-12-15T00:00:00Z')).id).toBe('cfg-2');
    expect(selectActiveFeeConfig([v1, v2], new Date('2026-12-05T00:00:00Z')).id).toBe('cfg-1');
  });
});

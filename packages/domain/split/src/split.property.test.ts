import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeComboStepSplits,
  computeProportionalRefundSplit,
  computeSplit,
  SplitExceedsNetError,
} from './split.ts';

const NUM_RUNS = 1000;

describe('Split domain property-based tests (T020 — Merge Gate, REQ-PAG-040/045, SC-001)', () => {
  it('standard split: Σ parts === netCents, every part >= 0n, remainder goes to business, fail-closed if parts > netCents', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 10_000_000n }), // grossCents (R$ 0.01 .. R$ 100,000.00)
        fc.integer({ min: 0, max: 10_000 }), // pspFee share in bps of gross
        fc.integer({ min: 0, max: 5_000 }), // takeRateBps (0% .. 50%)
        fc.bigInt({ min: 0n, max: 50_000n }), // bookingFeeCents
        fc.integer({ min: 0, max: 3_000 }), // idleFeeBps (0% .. 30%)
        fc.bigInt({ min: 0n, max: 10_000_000n }), // commissionCents
        fc.boolean(), // professionalHasActivePayee
        (
          grossCents,
          pspFeeBps,
          takeRateBps,
          bookingFeeCents,
          idleFeeBps,
          rawCommission,
          professionalHasActivePayee,
        ) => {
          const pspFeeCents = (grossCents * BigInt(pspFeeBps)) / 10_000n;
          const netCents = grossCents - pspFeeCents;
          // Bound commission around gross to test both valid and fail-closed overflow cases
          const commissionCents = rawCommission % (grossCents + 500n);

          const expectedKoovelaTake = (grossCents * BigInt(takeRateBps)) / 10_000n;
          const expectedKoovelaIdle = (grossCents * BigInt(idleFeeBps)) / 10_000n;
          const expectedNonBusiness =
            expectedKoovelaTake + bookingFeeCents + expectedKoovelaIdle + commissionCents;

          const input = {
            grossCents,
            pspFeeCents,
            takeRateBps,
            bookingFeeCents,
            idleFeeBps,
            commissionCents,
            businessPayeeId: 'pay_biz_000001_0000001',
            professionalId: 'pro_000001_0000001_0000',
            professionalPayeeId: professionalHasActivePayee ? 'pay_pro_000001_0000001' : null,
            professionalHasActivePayee,
          };

          if (expectedNonBusiness > netCents) {
            expect(() => computeSplit(input)).toThrow(SplitExceedsNetError);
            return;
          }

          const result = computeSplit(input);
          expect(result.zeroAmount).toBe(false);
          expect(result.netCents).toBe(netCents);

          const sum = result.parts.reduce((acc, part) => acc + part.amountCents, 0n);
          expect(sum).toBe(netCents);

          for (const part of result.parts) {
            expect(part.amountCents).toBeGreaterThanOrEqual(0n);
          }

          const businessPart = result.parts.find((p) => p.party === 'business');
          expect(businessPart).toBeDefined();
          expect(businessPart!.amountCents).toBe(netCents - expectedNonBusiness);

          if (commissionCents > 0n) {
            const proPart = result.parts.find((p) => p.party === 'professional');
            expect(proPart).toBeDefined();
            expect(proPart!.amountCents).toBe(commissionCents);
            expect(proPart!.status).toBe(
              professionalHasActivePayee ? 'settled' : 'pending_professional',
            );
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('zero-value service (grossCents === 0n) always returns empty parts and zeroAmount: true', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.bigInt({ min: 0n, max: 10_000n }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.bigInt({ min: 0n, max: 10_000n }),
        fc.boolean(),
        (takeRateBps, bookingFeeCents, idleFeeBps, commissionCents, isHealthVertical) => {
          const result = computeSplit({
            grossCents: 0n,
            pspFeeCents: 0n,
            takeRateBps,
            bookingFeeCents,
            idleFeeBps,
            commissionCents,
            isHealthVertical,
            businessPayeeId: 'pay_biz_000001_0000001',
          });

          expect(result.zeroAmount).toBe(true);
          expect(result.netCents).toBe(0n);
          expect(result.parts).toEqual([]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('health vertical (REQ-PAG-046): only Koovela booking fee + business, never professional or take/idle rate', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 5_000_000n }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.bigInt({ min: 0n, max: 50_000n }),
        fc.integer({ min: 0, max: 3_000 }),
        fc.bigInt({ min: 0n, max: 100_000n }),
        (grossCents, pspFeeBps, takeRateBps, bookingFeeCents, idleFeeBps, commissionCents) => {
          const pspFeeCents = (grossCents * BigInt(pspFeeBps)) / 10_000n;
          const netCents = grossCents - pspFeeCents;

          const input = {
            grossCents,
            pspFeeCents,
            takeRateBps,
            bookingFeeCents,
            idleFeeBps,
            commissionCents,
            isHealthVertical: true,
            businessPayeeId: 'pay_biz_000001_0000001',
            professionalId: 'pro_000001_0000001_0000',
            professionalPayeeId: 'pay_pro_000001_0000001',
            professionalHasActivePayee: true,
          };

          if (bookingFeeCents > netCents) {
            expect(() => computeSplit(input)).toThrow(SplitExceedsNetError);
            return;
          }

          const result = computeSplit(input);
          const sum = result.parts.reduce((acc, p) => acc + p.amountCents, 0n);
          expect(sum).toBe(netCents);

          for (const part of result.parts) {
            expect(['business', 'koovela_booking_fee']).toContain(part.party);
            expect(part.amountCents).toBeGreaterThanOrEqual(0n);
          }

          const businessPart = result.parts.find((p) => p.party === 'business');
          expect(businessPart?.amountCents).toBe(netCents - bookingFeeCents);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('discounts ([D17] loyalty or campaign): Σ parts === netCents with commission on full or discounted base', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 100n, max: 5_000_000n }), // fullPriceCents
        fc.integer({ min: 0, max: 10_000 }), // discountBps
        fc.boolean(), // commissionOnFullBase
        fc.integer({ min: 0, max: 6_000 }), // commissionBps
        fc.integer({ min: 0, max: 500 }), // pspFeeBps
        fc.integer({ min: 0, max: 1_500 }), // takeRateBps
        (
          fullPriceCents,
          discountBps,
          commissionOnFullBase,
          commissionBps,
          pspFeeBps,
          takeRateBps,
        ) => {
          const discountCents = (fullPriceCents * BigInt(discountBps)) / 10_000n;
          const grossCents = fullPriceCents - discountCents;
          const pspFeeCents = (grossCents * BigInt(pspFeeBps)) / 10_000n;
          const commissionBase = commissionOnFullBase ? fullPriceCents : grossCents;
          const commissionCents = (commissionBase * BigInt(commissionBps)) / 10_000n;

          if (grossCents === 0n) {
            const res = computeSplit({
              grossCents: 0n,
              pspFeeCents: 0n,
              takeRateBps,
              bookingFeeCents: 0n,
              commissionCents,
              businessPayeeId: 'pay_biz_000001_0000001',
            });
            expect(res.zeroAmount).toBe(true);
            expect(res.parts).toEqual([]);
            return;
          }

          const netCents = grossCents - pspFeeCents;
          const koovelaTake = (grossCents * BigInt(takeRateBps)) / 10_000n;
          const input = {
            grossCents,
            pspFeeCents,
            takeRateBps,
            bookingFeeCents: 0n,
            commissionCents,
            businessPayeeId: 'pay_biz_000001_0000001',
            professionalId: 'pro_000001_0000001_0000',
            professionalPayeeId: 'pay_pro_000001_0000001',
            professionalHasActivePayee: true,
          };

          if (koovelaTake + commissionCents > netCents) {
            expect(() => computeSplit(input)).toThrow(SplitExceedsNetError);
            return;
          }

          const res = computeSplit(input);
          const sum = res.parts.reduce((acc, p) => acc + p.amountCents, 0n);
          expect(sum).toBe(netCents);
          for (const part of res.parts) {
            expect(part.amountCents).toBeGreaterThanOrEqual(0n);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('combo steps (T069): one professional part per step, Σ parts === netCents, all parts >= 0n', () => {
    const stepArb = fc
      .record({
        servicePriceCents: fc.bigInt({ min: 100n, max: 500_000n }),
        discountBps: fc.integer({ min: 0, max: 5_000 }),
        commissionBps: fc.integer({ min: 0, max: 5_000 }),
        hasActivePayee: fc.boolean(),
      })
      .map((s) => {
        const discountShareCents = (s.servicePriceCents * BigInt(s.discountBps)) / 10_000n;
        const stepNetPrice = s.servicePriceCents - discountShareCents;
        const commissionCents = (stepNetPrice * BigInt(s.commissionBps)) / 10_000n;
        return {
          servicePriceCents: s.servicePriceCents,
          discountShareCents,
          stepNetPrice,
          commissionCents,
          hasActivePayee: s.hasActivePayee,
        };
      });

    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 0, max: 500 }), // pspFeeBps
        fc.integer({ min: 0, max: 1_500 }), // takeRateBps
        fc.bigInt({ min: 0n, max: 1_000n }), // bookingFeeCents
        (rawSteps, pspFeeBps, takeRateBps, bookingFeeCents) => {
          const grossCents = rawSteps.reduce((acc, s) => acc + s.stepNetPrice, 0n);
          const pspFeeCents = (grossCents * BigInt(pspFeeBps)) / 10_000n;
          const netCents = grossCents - pspFeeCents;

          const steps = rawSteps.map((s, idx) => ({
            stepIndex: idx,
            servicePriceCents: s.servicePriceCents,
            discountShareCents: s.discountShareCents,
            professionalId: `pro_step_${String(idx).padStart(2, '0')}_0000001`,
            professionalPayeeId: s.hasActivePayee
              ? `pay_step_${String(idx).padStart(2, '0')}_0000001`
              : null,
            professionalHasActivePayee: s.hasActivePayee,
            commissionCents: s.commissionCents,
            commissionRuleVersionId: `crv_step_${String(idx).padStart(2, '0')}_0000001`,
          }));

          const koovelaTake = (grossCents * BigInt(takeRateBps)) / 10_000n;
          const totalComm = steps.reduce((acc, s) => acc + s.commissionCents, 0n);

          const input = {
            grossCents,
            pspFeeCents,
            takeRateBps,
            bookingFeeCents,
            businessPayeeId: 'pay_biz_000001_0000001',
            steps,
          };

          if (koovelaTake + bookingFeeCents + totalComm > netCents) {
            expect(() => computeComboStepSplits(input)).toThrow(SplitExceedsNetError);
            return;
          }

          const result = computeComboStepSplits(input);
          const sum = result.parts.reduce((acc, p) => acc + p.amountCents, 0n);
          expect(sum).toBe(netCents);

          for (const part of result.parts) {
            expect(part.amountCents).toBeGreaterThanOrEqual(0n);
          }

          const proParts = result.parts.filter((p) => p.party === 'professional');
          const expectedProPartsCount = steps.filter((s) => s.commissionCents > 0n).length;
          expect(proParts.length).toBe(expectedProPartsCount);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('proportional refund split: Σ refundParts === refundCents, 0n <= part <= originalPart', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 100n, max: 5_000_000n }),
        fc.integer({ min: 0, max: 400 }), // pspFeeBps
        fc.integer({ min: 0, max: 1_500 }), // takeRateBps
        fc.bigInt({ min: 0n, max: 500n }), // bookingFeeCents
        fc.integer({ min: 0, max: 4_000 }), // commissionBps of gross
        fc.integer({ min: 0, max: 10_000 }), // refund share bps
        (grossCents, pspFeeBps, takeRateBps, bookingFeeCents, commissionBps, refundBps) => {
          const pspFeeCents = (grossCents * BigInt(pspFeeBps)) / 10_000n;
          const netCents = grossCents - pspFeeCents;
          const commissionCents = (grossCents * BigInt(commissionBps)) / 10_000n;
          const koovelaTake = (grossCents * BigInt(takeRateBps)) / 10_000n;

          if (koovelaTake + bookingFeeCents + commissionCents > netCents) {
            return;
          }

          const split = computeSplit({
            grossCents,
            pspFeeCents,
            takeRateBps,
            bookingFeeCents,
            commissionCents,
            businessPayeeId: 'pay_biz_000001_0000001',
            professionalId: 'pro_000001_0000001_0000',
            professionalPayeeId: 'pay_pro_000001_0000001',
            professionalHasActivePayee: true,
          });

          const refundCents = (split.netCents * BigInt(refundBps)) / 10_000n;
          const refundParts = computeProportionalRefundSplit(split.parts, refundCents);

          if (refundCents === 0n) {
            expect(refundParts).toEqual([]);
            return;
          }

          const refundSum = refundParts.reduce((acc, p) => acc + p.amountCents, 0n);
          expect(refundSum).toBe(refundCents);

          for (let i = 0; i < refundParts.length; i++) {
            expect(refundParts[i]!.amountCents).toBeGreaterThanOrEqual(0n);
            expect(refundParts[i]!.amountCents).toBeLessThanOrEqual(split.parts[i]!.amountCents);
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('fail-closed on negative grossCents, negative pspFeeCents, or pspFeeCents > grossCents', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        (a, b) => {
          expect(() =>
            computeSplit({
              grossCents: -a,
              pspFeeCents: 0n,
              takeRateBps: 500,
              bookingFeeCents: 0n,
              businessPayeeId: 'pay_biz_000001_0000001',
            }),
          ).toThrow(SplitExceedsNetError);

          expect(() =>
            computeSplit({
              grossCents: a,
              pspFeeCents: -b,
              takeRateBps: 500,
              bookingFeeCents: 0n,
              businessPayeeId: 'pay_biz_000001_0000001',
            }),
          ).toThrow(SplitExceedsNetError);

          expect(() =>
            computeSplit({
              grossCents: a,
              pspFeeCents: a + b,
              takeRateBps: 500,
              bookingFeeCents: 0n,
              businessPayeeId: 'pay_biz_000001_0000001',
            }),
          ).toThrow(SplitExceedsNetError);
        },
      ),
      { numRuns: 200 },
    );
  });
});

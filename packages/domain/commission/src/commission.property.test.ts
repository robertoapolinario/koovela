import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { calculateCommission, resolveCommissionRule, sessionGrossCents, type CommissionRuleCandidate } from './index.ts';

describe('cálculo puro de comissão (propriedades)', () => {
  it('soma comissão + parte do negócio igual à base para toda entrada sem piso acima da base e nunca usa ponto flutuante', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        fc.constantFrom<'full' | 'discounted'>('full', 'discounted'),
        fc.boolean(),
        (fullPriceNum, discountBps, feeBps, rateBps, baseKind, deductFees) => {
          const fullPrice = BigInt(fullPriceNum);
          const discount = (fullPrice * BigInt(discountBps)) / 10_000n;
          const fees = (fullPrice * BigInt(feeBps)) / 10_000n;
          const res = calculateCommission({
            full_price_cents: fullPrice,
            discount_cents: discount,
            payment_fees_cents: fees,
            settings: { base: baseKind, deduct_payment_fees: deductFees },
            rule: {
              rule_id: 'r1',
              version_id: 'v1',
              level: 'business',
              rate_bps: rateBps,
              owner_share_bps: null,
              floor_cents: null,
              cap_cents: null,
            },
          });
          expect(typeof res.base_cents).toBe('bigint');
          expect(typeof res.commission_cents).toBe('bigint');
          expect(typeof res.owner_share_cents).toBe('bigint');
          expect(res.base_cents).toBeGreaterThanOrEqual(0n);
          expect(res.commission_cents).toBeGreaterThanOrEqual(0n);
          expect(res.owner_share_cents).toBeGreaterThanOrEqual(0n);
          expect(res.commission_cents + res.owner_share_cents).toBe(res.base_cents);
          expect(res.commission_cents).toBeLessThanOrEqual(res.base_cents);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('arredondamento floor envia sempre a fração de centavo ao estabelecimento e respeita piso/teto', () => {
    const r1 = calculateCommission({
      full_price_cents: 101n,
      discount_cents: 0n,
      payment_fees_cents: 0n,
      settings: { base: 'full', deduct_payment_fees: false },
      rule: { rule_id: 'r', version_id: 'v', level: 'service', rate_bps: 3333, owner_share_bps: null, floor_cents: null, cap_cents: null },
    });
    expect(r1.commission_cents).toBe(33n);
    expect(r1.owner_share_cents).toBe(68n);

    const rFloor = calculateCommission({
      full_price_cents: 10_000n,
      discount_cents: 0n,
      payment_fees_cents: 0n,
      settings: { base: 'full', deduct_payment_fees: false },
      rule: { rule_id: 'r', version_id: 'v', level: 'service', rate_bps: 1000, owner_share_bps: null, floor_cents: 2500n, cap_cents: 4000n },
    });
    expect(rFloor).toMatchObject({ base_cents: 10_000n, commission_cents: 2500n, owner_share_cents: 7500n, floor_applied: true, cap_applied: false });

    const rCap = calculateCommission({
      full_price_cents: 10_000n,
      discount_cents: 0n,
      payment_fees_cents: 0n,
      settings: { base: 'full', deduct_payment_fees: false },
      rule: { rule_id: 'r', version_id: 'v', level: 'service', rate_bps: 8000, owner_share_bps: null, floor_cents: 2500n, cap_cents: 4000n },
    });
    expect(rCap).toMatchObject({ base_cents: 10_000n, commission_cents: 4000n, owner_share_cents: 6000n, floor_applied: false, cap_applied: true });
  });

  it('pacote de N sessões conserva exatamente o valor total na soma das sessões', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.integer({ min: 1, max: 24 }), (totalNum, sessions) => {
        const total = BigInt(totalNum);
        let sum = 0n;
        for (let i = 1; i <= sessions; i++) sum += sessionGrossCents(total, sessions, i);
        expect(sum).toBe(total);
      }),
      { numRuns: 150 },
    );
  });

  it('arrendatário de estação usa owner_share_bps com sobra para o profissional e soma = base', () => {
    const res = calculateCommission({
      full_price_cents: 10_001n,
      discount_cents: 0n,
      payment_fees_cents: 0n,
      settings: { base: 'full', deduct_payment_fees: false },
      rule: { rule_id: 'r', version_id: 'v', level: 'professional', rate_bps: 7000, owner_share_bps: 3000, floor_cents: null, cap_cents: null },
    });
    expect(res.owner_share_cents).toBe(3000n);
    expect(res.commission_cents).toBe(7001n);
  });

  it('precedência resolve professional_service > service > professional > business respeitando vigência', () => {
    const t0 = new Date('2026-01-01T00:00:00.000Z');
    const tFuture = new Date('2027-01-01T00:00:00.000Z');
    const rules: CommissionRuleCandidate[] = [
      { rule_id: 'rb', version_id: 'vb', level: 'business', professional_id: null, service_id: null, rate_bps: 3000, owner_share_bps: null, floor_cents: null, cap_cents: null, valid_from: t0, valid_to: null },
      { rule_id: 'rp', version_id: 'vp', level: 'professional', professional_id: 'p1', service_id: null, rate_bps: 4000, owner_share_bps: null, floor_cents: null, cap_cents: null, valid_from: t0, valid_to: null },
      { rule_id: 'rs', version_id: 'vs', level: 'service', professional_id: null, service_id: 's1', rate_bps: 5000, owner_share_bps: null, floor_cents: null, cap_cents: null, valid_from: t0, valid_to: null },
      { rule_id: 'rps', version_id: 'vps', level: 'professional_service', professional_id: 'p1', service_id: 's1', rate_bps: 6000, owner_share_bps: null, floor_cents: null, cap_cents: null, valid_from: tFuture, valid_to: null },
    ];
    // Before tFuture, `service` wins over `professional` and `business`!
    const activeMid = resolveCommissionRule(rules, { professional_id: 'p1', service_id: 's1', at: new Date('2026-06-01T00:00:00.000Z') });
    expect(activeMid?.level).toBe('service');

    // After tFuture, `professional_service` wins!
    const activeFuture = resolveCommissionRule(rules, { professional_id: 'p1', service_id: 's1', at: new Date('2027-02-01T00:00:00.000Z') });
    expect(activeFuture?.level).toBe('professional_service');

    // Different service `s2` with `p1` falls back to `professional`!
    const activePro = resolveCommissionRule(rules, { professional_id: 'p1', service_id: 's2', at: new Date('2026-06-01T00:00:00.000Z') });
    expect(activePro?.level).toBe('professional');

    // Different pro `p2` & service `s2` falls back to `business`!
    const activeBiz = resolveCommissionRule(rules, { professional_id: 'p2', service_id: 's2', at: new Date('2026-06-01T00:00:00.000Z') });
    expect(activeBiz?.level).toBe('business');
  });
});

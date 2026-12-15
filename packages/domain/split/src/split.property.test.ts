import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { computeSplit } from './split.ts';

describe('computeSplit — propriedades (T020, portão de merge)', () => {
  it('soma das partes == líquido; nenhuma parte negativa; resto vai para o estabelecimento', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 1_000_000n }), // gross_cents
        fc.bigInt({ min: 0n, max: 50_000n }), // psp_fee_cents
        fc.integer({ min: 0, max: 3000 }), // take_rate_bps (0..30%)
        fc.bigInt({ min: 0n, max: 500n }), // booking_fee_cents
        fc.integer({ min: 0, max: 5000 }), // professional_pct_bps (0..50%)
        fc.boolean(), // is_health
        (gross, pspFeeRaw, takeRateBps, bookingFee, proBps, isHealth) => {
          const pspFee = pspFeeRaw > gross ? gross : pspFeeRaw;
          const net = gross - pspFee;
          const proCents = isHealth ? 0n : (net * BigInt(proBps)) / 10_000n;

          const res = computeSplit({
            gross_cents: gross,
            psp_fee_cents: pspFee,
            take_rate_bps: takeRateBps,
            booking_fee_cents: bookingFee,
            professional_commission_cents: proCents,
            is_health: isHealth,
          });

          if (!res.ok) {
            expect(res.error).toBe('split_exceeds_net');
            return;
          }

          const sum = res.koovela_cents + res.professional_cents + res.business_cents;
          expect(sum).toBe(net);
          expect(res.koovela_cents).toBeGreaterThanOrEqual(0n);
          expect(res.professional_cents).toBeGreaterThanOrEqual(0n);
          expect(res.business_cents).toBeGreaterThanOrEqual(0n);
          if (isHealth) {
            expect(res.professional_cents).toBe(0n);
          }
        },
      ),
    );
  });

  it('valor zero não gera split', () => {
    const res = computeSplit({
      gross_cents: 0n,
      psp_fee_cents: 0n,
      take_rate_bps: 500,
      booking_fee_cents: 100n,
      professional_commission_cents: 0n,
      is_health: false,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.koovela_cents).toBe(0n);
      expect(res.professional_cents).toBe(0n);
      expect(res.business_cents).toBe(0n);
    }
  });
});

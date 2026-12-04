import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { money, sum } from '@koovela/platform-money';
import { allocateComboDiscount } from './discount.ts';

// T030 — propriedade de rateio determinístico (fast-check, REQ-CAT-034, SC-004):
//   - soma(rateios) === desconto_total
//   - soma(preço_i - rateio_i) === preço_do_combo
//   - cada rateio >= 0 e rateio_i <= preço_i
//   - determinístico (mesmos argumentos → mesmo array)
//   - resto da divisão inteira vai integralmente para a ÚLTIMA etapa.
describe('rateio de desconto do combo (propriedades)', () => {
  it('conserva centavos em todas as combinações de 2..5 etapas e joga resto na última', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 100, max: 100_000 }), { minLength: 2, maxLength: 5 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (rawPrices, discountSeed) => {
          const stepPrices = rawPrices.map((c) => money(BigInt(c)));
          const totalSum = sum(stepPrices);
          const totalDiscount = money(BigInt(discountSeed) % (totalSum.cents + 1n));

          const shares1 = allocateComboDiscount(totalDiscount, stepPrices);
          const shares2 = allocateComboDiscount(totalDiscount, stepPrices);

          expect(shares1).toEqual(shares2);
          expect(shares1).toHaveLength(stepPrices.length);
          expect(sum(shares1).cents).toBe(totalDiscount.cents);

          let paidSum = 0n;
          for (let i = 0; i < stepPrices.length; i++) {
            expect(shares1[i]!.cents).toBeGreaterThanOrEqual(0n);
            expect(shares1[i]!.cents).toBeLessThanOrEqual(stepPrices[i]!.cents);
            paidSum += stepPrices[i]!.cents - shares1[i]!.cents;
          }
          expect(paidSum).toBe(totalSum.cents - totalDiscount.cents);

          // Confere que a última etapa absorve o resto e etapas anteriores só recebem sobra se as seguintes atingirem o teto `preço_i`.
          for (let i = 0; i < stepPrices.length - 1; i++) {
            const expectedFloor =
              totalDiscount.cents === 0n ? 0n : (totalDiscount.cents * stepPrices[i]!.cents) / totalSum.cents;
            if (shares1[i]!.cents !== expectedFloor) {
              expect(shares1[i]!.cents).toBeGreaterThan(expectedFloor);
              for (let j = i + 1; j < stepPrices.length; j++) {
                expect(shares1[j]!.cents).toBe(stepPrices[j]!.cents);
              }
            }
          }
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('rejeita desconto negativo (preço do combo acima da soma)', () => {
    expect(() => allocateComboDiscount(money(-1n), [money(5000n), money(5000n)])).toThrow(
      expect.objectContaining({ code: 'catalog.combo_price_above_sum' }),
    );
  });
});

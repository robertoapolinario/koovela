import { add, money, sum, type Money } from '@koovela/platform-money';
import { AppError } from '@koovela/platform-errors';

/**
 * Rateio determinístico do desconto do combo por etapa (T034; research R4; REQ-CAT-034, SC-004):
 *   desconto = soma(etapas) - preço_do_combo
 *   etapa i  = floor(desconto * preço_i / soma)
 *   resto    = desconto - soma(pisos) → somado à ÚLTIMA etapa (respeitando o teto `preço_i`,
 *              com eventual sobra mínima distribuída de trás para frente em casos de ~100% desconto).
 */
export function allocateComboDiscount(totalDiscount: Money, stepPrices: readonly Money[]): Money[] {
  if (stepPrices.length === 0) throw new AppError('catalog.combo_steps_out_of_range', 422);
  if (totalDiscount.cents < 0n) throw new AppError('catalog.combo_price_above_sum', 422);
  const totalSum = sum(stepPrices, totalDiscount.currency);
  if (totalDiscount.cents === 0n || totalSum.cents === 0n) {
    return stepPrices.map(() => money(0n, totalDiscount.currency));
  }

  const shares = stepPrices.map((p) => (totalDiscount.cents * p.cents) / totalSum.cents);
  let allocated = shares.reduce((acc, v) => acc + v, 0n);
  let rem = totalDiscount.cents - allocated;

  for (let i = stepPrices.length - 1; i >= 0 && rem > 0n; i--) {
    const headroom = stepPrices[i]!.cents - shares[i]!;
    if (headroom <= 0n) continue;
    const take = rem <= headroom ? rem : headroom;
    shares[i] = shares[i]! + take;
    rem -= take;
    allocated += take;
  }
  void allocated;
  return shares.map((c) => add(money(0n, totalDiscount.currency), money(c, totalDiscount.currency)));
}

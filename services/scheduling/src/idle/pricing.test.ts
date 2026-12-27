import { expect, it } from 'vitest';
import { discountedCents } from './pricing.ts';

it('o preço com desconto é em centavos, arredondado para baixo (REQ-FIL-033)', () => {
  expect(discountedCents(6000n, 2000)).toBe(4800n);
  expect(discountedCents(9999n, 1500)).toBe(8499n);
  expect(discountedCents(1n, 1)).toBe(0n);
  expect(discountedCents(8000n, 0)).toBe(8000n);
});

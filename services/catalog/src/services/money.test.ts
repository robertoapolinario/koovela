import { describe, expect, it } from 'vitest';
import { format, money, type Money } from '@koovela/platform-money';
import { moneyFromCents, moneyToJson, parseMoneyInput } from './money.ts';

describe('catalog money rules (T005; REQ-CAT-002)', () => {
  it('aceita centavos inteiros >= 0 em BRL e devolve Money imutável', () => {
    const m: Money = parseMoneyInput({ amount_cents: 12000, currency: 'BRL' });
    expect(m.cents).toBe(12000n);
    expect(m.currency).toBe('BRL');
    expect(format(m)).toBe('R$\u00a0120,00');

    const zero = parseMoneyInput({ amount_cents: 0, currency: 'BRL' });
    expect(zero.cents).toBe(0n);
  });

  it('recusa fração de centavo, valor negativo ou moeda diferente de BRL', () => {
    expect(() => parseMoneyInput({ amount_cents: 120.5, currency: 'BRL' })).toThrow();
    expect(() => parseMoneyInput({ amount_cents: -1, currency: 'BRL' })).toThrow();
    expect(() => parseMoneyInput({ amount_cents: 1000, currency: 'USD' })).toThrow();
  });

  it('rejeita number em money() do platform-money no tipo e em execução', () => {
    // @ts-expect-error number não é aceito em Money
    expect(() => money(100)).toThrow(TypeError);
    const m = moneyFromCents(4590n);
    expect(moneyToJson(m)).toEqual({ amount_cents: 4590, currency: 'BRL' });
  });
});

import { money, type Currency, type Money } from '@koovela/platform-money';
import { AppError } from '@koovela/platform-errors';

export function centsOf(raw: bigint | string): bigint {
  if (typeof raw === 'bigint') return raw;
  if (!/^-?\d+$/.test(raw)) throw new AppError('platform.validation', 422);
  return BigInt(raw);
}

export function parseMoneyInput(input: { readonly amount_cents: unknown; readonly currency?: unknown }): Money {
  if (typeof input.amount_cents !== 'number' && typeof input.amount_cents !== 'bigint') {
    throw new AppError('platform.validation', 422);
  }
  const currency = input.currency ?? 'BRL';
  if (currency !== 'BRL') throw new AppError('platform.validation', 422);
  if (typeof input.amount_cents === 'number') {
    if (!Number.isSafeInteger(input.amount_cents) || input.amount_cents < 0) {
      throw new AppError('platform.validation', 422);
    }
    return money(BigInt(input.amount_cents), 'BRL');
  }
  if (input.amount_cents < 0n) throw new AppError('platform.validation', 422);
  return money(input.amount_cents, 'BRL');
}

export type JsonMoney = { readonly amount_cents: bigint; readonly currency: Currency } | { readonly amount_cents: ReturnType<typeof Number>; readonly currency: Currency };

/** Converte `Money` (bigint) para `{ amount_cents, currency }` apenas na borda HTTP. */
export function moneyToJson(m: Money): { readonly amount_cents: ReturnType<typeof Number>; readonly currency: Currency } {
  return { amount_cents: Number(m.cents), currency: m.currency };
}

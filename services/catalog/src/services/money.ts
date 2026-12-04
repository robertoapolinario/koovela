import { money, type Currency, type Money } from '@koovela/platform-money';
import { AppError } from '@koovela/platform-errors';

export function moneyFromCents(cents: bigint, currency: Currency = 'BRL'): Money {
  if (cents < 0n) throw new AppError('catalog.invalid_money', 422);
  return money(cents, currency);
}

export function centsOf(raw: bigint | number | string): bigint {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) throw new AppError('catalog.invalid_money', 422);
    return BigInt(raw);
  }
  if (!/^\d+$/.test(raw)) throw new AppError('catalog.invalid_money', 422);
  return BigInt(raw);
}

export function parseMoneyInput(input: { readonly amount_cents: unknown; readonly currency?: unknown }): Money {
  if (typeof input.amount_cents !== 'number' && typeof input.amount_cents !== 'bigint') {
    throw new AppError('catalog.invalid_money', 422);
  }
  const currency = input.currency ?? 'BRL';
  if (currency !== 'BRL') throw new AppError('catalog.invalid_currency', 422);
  if (typeof input.amount_cents === 'number') {
    if (!Number.isSafeInteger(input.amount_cents) || input.amount_cents < 0) {
      throw new AppError('catalog.invalid_money', 422);
    }
    return money(BigInt(input.amount_cents), 'BRL');
  }
  return moneyFromCents(input.amount_cents, 'BRL');
}

/** Converte `Money` (bigint) para o objeto JSON `{ amount_cents, currency }` apenas na borda HTTP. */
export function moneyToJson(m: Money): { readonly amount_cents: ReturnType<typeof Number>; readonly currency: Currency } {
  return { amount_cents: Number(m.cents), currency: m.currency };
}

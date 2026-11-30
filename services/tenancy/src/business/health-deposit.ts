import type { Kysely } from 'kysely';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';

/**
 * Sinal do consumidor em saúde (DF v0.9 `[D48]`; spec 005, T048; REQ-NEG-057): a Koovela configura a
 * faixa no back-office (`tenancy_setting.health_deposit_range`), SEM semente e SEM padrão no código
 * (limites pendentes da `[PEN-08]`); sem faixa, o sinal não se aplica. O negócio de saúde escolhe o
 * valor dentro da faixa; a página mostra o valor (nunca o preço). Cobrança, estorno, retenção, fee e
 * repasse são das specs 010, 012 e 018.
 */
export const RANGE_KEY = 'health_deposit_range';
export interface DepositRange {
  readonly min_cents: bigint;
  readonly max_cents: bigint;
  readonly currency: 'BRL';
  readonly version: number;
}

export async function getDepositRange(platform: Kysely<TenancyDb>): Promise<DepositRange | null> {
  const r = await platform.selectFrom('tenancy_setting').select(['value', 'version']).where('setting_key', '=', RANGE_KEY).executeTakeFirst();
  if (!r) return null;
  const v = (typeof r.value === 'string' ? JSON.parse(r.value) : r.value) as { min_cents: string; max_cents: string; currency: 'BRL' };
  return { min_cents: BigInt(v.min_cents), max_cents: BigInt(v.max_cents), currency: v.currency, version: Number(r.version) };
}

export async function setDepositRange(
  platform: Kysely<TenancyDb>,
  admin: { readonly accountId: string; readonly profile: 'sre'; readonly ip: string; readonly requestId: string; readonly correlationId: string },
  input: { readonly minCents: bigint; readonly maxCents: bigint; readonly justification: string },
): Promise<DepositRange> {
  if (input.minCents < 1n || input.maxCents < input.minCents) throw new AppError('tenancy.deposit_range_invalid', 422);
  return platform.transaction().execute(async (trx) => {
    const cur = await trx.selectFrom('tenancy_setting').select('version').where('setting_key', '=', RANGE_KEY).forUpdate().executeTakeFirst();
    const version = (cur ? Number(cur.version) : 0) + 1;
    const value = JSON.stringify({ min_cents: input.minCents.toString(), max_cents: input.maxCents.toString(), currency: 'BRL' });
    if (cur) await trx.updateTable('tenancy_setting').set({ value, version, updated_by: uuidToBin(admin.accountId), updated_at: new Date() }).where('setting_key', '=', RANGE_KEY).execute();
    else await trx.insertInto('tenancy_setting').values({ setting_key: RANGE_KEY, value, version, updated_by: uuidToBin(admin.accountId) }).execute();
    await record(trx as never, DOMAIN, {
      category: 'management',
      action: 'tenancy_setting.health_deposit_range.update',
      result: 'allowed',
      actor: { id: admin.accountId, profile: admin.profile },
      target: { type: 'tenancy_setting', id: RANGE_KEY },
      justification: input.justification,
      ip: admin.ip,
      requestId: admin.requestId,
      correlationId: admin.correlationId,
      details: { version, min_cents: input.minCents.toString(), max_cents: input.maxCents.toString() },
    });
    return { min_cents: input.minCents, max_cents: input.maxCents, currency: 'BRL', version };
  });
}

/** Valor do negócio: só saúde, só com faixa configurada, só dentro dela; `null` tira o sinal. */
export async function validateDeposit(platform: Kysely<TenancyDb>, healthRestricted: boolean, cents: bigint | null): Promise<bigint | null> {
  if (cents === null) return null;
  if (!healthRestricted) throw new AppError('tenancy.deposit_not_applicable', 422);
  if (cents < 1n) throw new AppError('tenancy.deposit_out_of_range', 422);
  const range = await getDepositRange(platform);
  if (!range) throw new AppError('tenancy.deposit_range_missing', 422);
  if (cents < range.min_cents || cents > range.max_cents) throw new AppError('tenancy.deposit_out_of_range', 422);
  return cents;
}

/** Sinal efetivo para exibir: o do negócio, só se ainda couber na faixa vigente (sem faixa, nenhum). */
export async function effectiveDeposit(platform: Kysely<TenancyDb>, cents: bigint | null): Promise<{ amount_cents: bigint; currency: 'BRL' } | null> {
  if (cents === null) return null;
  const range = await getDepositRange(platform);
  if (!range || cents < range.min_cents || cents > range.max_cents) return null;
  return { amount_cents: cents, currency: 'BRL' };
}

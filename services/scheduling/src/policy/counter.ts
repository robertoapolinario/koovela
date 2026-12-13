import { uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

export interface NoShowCounterView {
  readonly count: number;
  readonly last_dates: readonly string[];
  readonly count_12m: number;
  readonly has_recent_90d: boolean;
}

function parseDates(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string');
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function summarizeNoShowDates(dates: readonly string[], now = new Date()): {
  readonly count_12m: number;
  readonly has_recent_90d: boolean;
} {
  const ms12m = now.getTime() - 365 * 86400_000;
  const ms90d = now.getTime() - 90 * 86400_000;
  let count_12m = 0;
  let has_recent_90d = false;
  for (const iso of dates) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) continue;
    if (t >= ms12m) count_12m += 1;
    if (t >= ms90d) has_recent_90d = true;
  }
  return { count_12m, has_recent_90d };
}

export async function getNoShowCounter(
  db: Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>,
  businessId: string,
  consumerId: string,
  now = new Date(),
): Promise<NoShowCounterView> {
  const row = await db
    .selectFrom('scheduling_no_show_counter')
    .select(['count', 'last_dates'])
    .where('business_id', '=', uuidToBin(businessId))
    .where('consumer_id', '=', uuidToBin(consumerId))
    .executeTakeFirst();
  if (!row) return { count: 0, last_dates: [], count_12m: 0, has_recent_90d: false };
  const dates = parseDates(row.last_dates);
  const s = summarizeNoShowDates(dates, now);
  return { count: Number(row.count), last_dates: dates, ...s };
}

export async function incrementNoShowCounter(
  trx: Transaction<SchedulingTenantDb>,
  businessId: string,
  consumerId: string,
  at: Date,
): Promise<number> {
  const bizBin = uuidToBin(businessId);
  const conBin = uuidToBin(consumerId);
  const existing = await trx
    .selectFrom('scheduling_no_show_counter')
    .select(['count', 'last_dates'])
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', conBin)
    .forUpdate()
    .executeTakeFirst();

  const iso = at.toISOString();
  if (!existing) {
    await trx
      .insertInto('scheduling_no_show_counter')
      .values({ business_id: bizBin, consumer_id: conBin, count: 1, last_dates: JSON.stringify([iso]) })
      .execute();
    return 1;
  }
  const dates = [...parseDates(existing.last_dates), iso].slice(-50);
  const nextCount = Number(existing.count) + 1;
  await trx
    .updateTable('scheduling_no_show_counter')
    .set({ count: nextCount, last_dates: JSON.stringify(dates), updated_at: at })
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', conBin)
    .execute();
  return nextCount;
}

export async function decrementNoShowCounter(
  trx: Transaction<SchedulingTenantDb>,
  businessId: string,
  consumerId: string,
  at: Date,
): Promise<number> {
  const bizBin = uuidToBin(businessId);
  const conBin = uuidToBin(consumerId);
  const existing = await trx
    .selectFrom('scheduling_no_show_counter')
    .select(['count', 'last_dates'])
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', conBin)
    .forUpdate()
    .executeTakeFirst();
  if (!existing || Number(existing.count) <= 0) return 0;
  const dates = parseDates(existing.last_dates);
  if (dates.length > 0) dates.pop();
  const nextCount = Math.max(0, Number(existing.count) - 1);
  await trx
    .updateTable('scheduling_no_show_counter')
    .set({ count: nextCount, last_dates: JSON.stringify(dates), updated_at: at })
    .where('business_id', '=', bizBin)
    .where('consumer_id', '=', conBin)
    .execute();
  return nextCount;
}

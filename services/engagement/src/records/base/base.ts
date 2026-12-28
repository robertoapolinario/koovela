import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { sql } from 'kysely';
import type { TeamCaller } from '../../http/caller.ts';
import { normalizeName } from '../contacts.ts';
import { NEVER_CLIENT, recordsReach, TWELVE_MONTHS_MS, type RecordsDeps, type RecordsReach } from '../reach.ts';
import { parseTags } from '../record/record.ts';

export const BASE_PAGE = 50;

export interface BaseFilter {
  readonly businessId?: string | undefined;
  readonly branchId?: string | undefined;
  /** Começo do nome ou celular completo. */
  readonly q?: string | undefined;
  readonly lastVisitBefore?: Date | undefined;
  readonly firstSeenAfter?: Date | undefined;
  readonly minVisits12m?: number | undefined;
  readonly minSpend12mCents?: bigint | undefined;
  readonly minNoShows12m?: number | undefined;
  readonly tag?: string | undefined;
}

interface BaseRow {
  readonly consumer_id: Buffer;
  readonly display_name: string | null;
  readonly phone_masked: string | null;
  readonly preferred_name: string | null;
  readonly tags: unknown;
  readonly last_visit_at: Date | null;
  readonly visits_12m: number | string;
  readonly no_shows_12m: number | string;
  readonly spend_12m_cents: bigint | string;
  readonly matches: number | string;
}

/** Só número completo com DDD vira busca por celular; parte do celular não existe (CONST IV). */
const phoneOf = (q: string): string | null => {
  const digits = q.replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 13 && /^[\d+\s()-]+$/.test(q) ? digits : null;
};

const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Quem pode ver a base: Proprietário e Suporte em sessão (rede), Gerente e Recepção (as próprias filiais). */
export async function baseReach(deps: RecordsDeps, caller: TeamCaller, filter: BaseFilter): Promise<RecordsReach> {
  const reach = await recordsReach(deps, caller, filter.businessId);
  if (reach.onlyOwnClients) throw new AppError('authz.forbidden', 403);
  return reach;
}

/** Uma linha por cliente com agendamento no alcance, já filtrada (REQ-ANO-043). Nunca lê anotação nem alerta. */
export async function selectBase(deps: RecordsDeps, reach: RecordsReach, filter: BaseFilter, page: { readonly offset: number; readonly limit: number } | null): Promise<{ rows: BaseRow[]; matches: number }> {
  const nothing = { rows: [], matches: 0 };
  if (filter.minSpend12mCents !== undefined && !reach.seesSpend) throw new AppError('authz.forbidden', 403);
  if (filter.branchId && reach.branchIds && !reach.branchIds.includes(filter.branchId)) return nothing;
  const branches = filter.branchId ? [filter.branchId] : reach.branchIds;
  if (branches?.length === 0) return nothing;

  const q = filter.q?.trim();
  const phone = q ? phoneOf(q) : null;
  const byPhone = phone ? ((await deps.ports().consumerByPhone?.(phone)) ?? null) : null;
  if (phone && !byPhone) return nothing;

  const since = new Date((deps.now?.() ?? new Date()).getTime() - TWELVE_MONTHS_MS);
  const paid = reach.tdb
    .selectFrom('engagement_records_payment')
    .select(['appointment_id', sql<bigint | string>`SUM(amount_cents - refunded_cents)`.as('cents')])
    .where('voided', '=', false)
    .where('paid_at', '>=', since)
    .where('appointment_id', 'is not', null)
    .groupBy('appointment_id');
  const clients = reach.tdb
    .selectFrom('engagement_appointment_ref as r')
    .leftJoin(paid.as('pay'), 'pay.appointment_id', 'r.appointment_id')
    .select([
      'r.consumer_id',
      sql<Date>`MIN(r.start_at)`.as('first_seen_at'),
      sql<Date | null>`MAX(r.completed_at)`.as('last_visit_at'),
      sql<number>`SUM(CASE WHEN r.completed_at >= ${since} THEN 1 ELSE 0 END)`.as('visits_12m'),
      sql<number>`SUM(CASE WHEN r.state = 'NO_SHOW' AND r.start_at >= ${since} THEN 1 ELSE 0 END)`.as('no_shows_12m'),
      sql<bigint | string>`SUM(COALESCE(pay.cents, 0))`.as('spend_12m_cents'),
    ])
    .where('r.business_id', '=', uuidToBin(reach.businessId))
    .where('r.state', 'not in', NEVER_CLIENT)
    .$if(branches !== null, (qb) => qb.where('r.branch_id', 'in', (branches ?? []).map(uuidToBin)))
    .$if(byPhone !== null, (qb) => qb.where('r.consumer_id', '=', uuidToBin(byPhone ?? '')))
    .groupBy('r.consumer_id');

  let query = reach.tdb
    .selectFrom(clients.as('a'))
    .leftJoin('engagement_records_contact as c', 'c.consumer_id', 'a.consumer_id')
    .leftJoin('engagement_records_profile as p', (j) => j.onRef('p.consumer_id', '=', 'a.consumer_id').on('p.business_id', '=', uuidToBin(reach.businessId)))
    .select(['a.consumer_id', 'c.display_name', 'c.phone_masked', 'p.preferred_name', 'p.tags', 'a.last_visit_at', 'a.visits_12m', 'a.no_shows_12m', 'a.spend_12m_cents', sql<number>`COUNT(*) OVER ()`.as('matches')])
    .orderBy(sql`a.last_visit_at IS NULL`)
    .orderBy('a.last_visit_at', 'desc')
    .orderBy('a.consumer_id');
  if (q && !phone) query = query.where('c.display_name_norm', 'like', `${escapeLike(normalizeName(q))}%`);
  if (filter.lastVisitBefore) query = query.where('a.last_visit_at', '<', filter.lastVisitBefore);
  if (filter.firstSeenAfter) query = query.where('a.first_seen_at', '>=', filter.firstSeenAfter);
  if (filter.minVisits12m !== undefined) query = query.where('a.visits_12m', '>=', filter.minVisits12m);
  if (filter.minNoShows12m !== undefined) query = query.where('a.no_shows_12m', '>=', filter.minNoShows12m);
  if (filter.minSpend12mCents !== undefined) query = query.where('a.spend_12m_cents', '>=', filter.minSpend12mCents);
  if (filter.tag) query = query.where(sql<boolean>`JSON_CONTAINS(p.tags, JSON_QUOTE(${filter.tag}))`);
  if (page) query = query.limit(page.limit).offset(page.offset);
  const rows: BaseRow[] = await query.execute();
  return { rows, matches: Number(rows[0]?.matches ?? 0) };
}

const encodeCursor = (offset: number): string => Buffer.from(String(offset)).toString('base64url');
function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const offset = Number(Buffer.from(cursor, 'base64url').toString());
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AppError('platform.validation_error', 422);
  return offset;
}

/** Base de consumidores do negócio, uma página por vez (P11; REQ-ANO-043/045, SC-007). */
export async function listConsumerBase(deps: RecordsDeps, caller: TeamCaller, filter: BaseFilter, page: { readonly cursor?: string | undefined; readonly limit?: number | undefined } = {}) {
  const reach = await baseReach(deps, caller, filter);
  const limit = page.limit ?? BASE_PAGE;
  const offset = decodeCursor(page.cursor);
  const { rows, matches } = await selectBase(deps, reach, filter, { offset, limit });
  const alerts = await deps.care.withActiveAlert(reach.tdb, reach.businessId, rows.map((r) => r.consumer_id));
  return {
    business_id: reach.businessId,
    health: reach.health,
    total: matches,
    next_cursor: offset + rows.length < matches ? encodeCursor(offset + rows.length) : null,
    items: rows.map((r) => {
      const consumerId = binToUuid(r.consumer_id);
      return {
        consumer_id: consumerId,
        display_name: r.display_name,
        phone_masked: r.phone_masked,
        preferred_name: r.preferred_name,
        tags: parseTags(r.tags),
        last_visit_at: r.last_visit_at ? r.last_visit_at.toISOString() : null,
        visits_12m: Number(r.visits_12m),
        spend_12m_cents: reach.seesSpend ? Number(r.spend_12m_cents) : null,
        no_shows_12m: Number(r.no_shows_12m),
        has_active_alert: alerts.has(consumerId),
      };
    }),
  };
}

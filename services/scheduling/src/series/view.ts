import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Selectable } from 'kysely';
import type { SchedulingTenantDb, SeriesOccurrenceState, SeriesState } from '../db.ts';
import { dateOnly, versionFor, type RuleVersionRow } from './rule.ts';
import { canEndWithoutFees, newTermsFrom } from './price-change-notice.ts';

export interface SeriesRuleView {
  readonly frequency: string;
  readonly month_position?: number | 'last' | undefined;
  readonly ends: string;
  readonly after_n?: number | undefined;
  readonly on_date?: string | undefined;
  readonly payment_mode: string;
  readonly package_account_id?: string | undefined;
}

export interface SeriesOccurrenceView {
  readonly sequence: number;
  readonly planned_start: string;
  readonly state: SeriesOccurrenceState;
  readonly appointment_id: string | null;
  readonly alternatives: readonly { readonly start: string; readonly professional_id: string }[];
  readonly conflict_deadline: string | null;
}

/** Contrato `Series` (series.openapi.yaml), com campos extras para as telas (P06, C14/W16). */
export interface SeriesView {
  readonly series_id: string;
  readonly state: SeriesState;
  readonly rule: SeriesRuleView;
  readonly occurrences: readonly SeriesOccurrenceView[];
  readonly branch_id: string;
  readonly consumer_id: string;
  readonly professional_id: string | null;
  /** Último dia do vínculo do profissional (REQ-SER-042): a equipe passa a série a outro ou a encerra. */
  readonly professional_ends_on?: string | null;
  readonly item_kind: string;
  readonly item_id: string;
  readonly local_time: string;
  readonly weekday: number;
  readonly timezone: string;
  readonly paused_until: string | null;
  readonly end_reason: string | null;
  /** Aviso de mudança de preço ou política (T040; D59): quando saiu e até quando dá para encerrar sem custo. */
  readonly price_notice?: { readonly notified_at: string; readonly new_terms_from: string; readonly can_end_without_fees: boolean } | null;
}

type SeriesRow = SchedulingTenantDb['scheduling_series'];
type OccurrenceRow = Selectable<SchedulingTenantDb['scheduling_series_occurrence']>;

function parseAlternatives(raw: unknown): SeriesOccurrenceView['alternatives'] {
  if (!raw) return [];
  const v = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
  return Array.isArray(v) ? (v as SeriesOccurrenceView['alternatives']).slice(0, 3) : [];
}

export function buildSeriesView(series: SeriesRow, versions: readonly RuleVersionRow[], occurrences: readonly OccurrenceRow[]): SeriesView {
  const lastSeq = occurrences.reduce((m, o) => Math.max(m, o.sequence), 1);
  const v = versionFor(versions, lastSeq) ?? versions[0]!;
  const pos = v.month_position;
  return {
    series_id: binToUuid(series.series_id),
    state: series.state,
    rule: {
      frequency: v.frequency,
      ...(pos ? { month_position: pos === 'last' ? ('last' as const) : Number(pos) } : {}),
      ends: v.ends,
      ...(v.ends === 'after_n' ? { after_n: Number(v.end_value) } : {}),
      ...(v.ends === 'on_date' ? { on_date: String(v.end_value) } : {}),
      payment_mode: series.payment_mode,
      ...(series.package_account_id ? { package_account_id: binToUuid(series.package_account_id) } : {}),
    },
    occurrences: [...occurrences]
      .sort((a, b) => a.sequence - b.sequence)
      .map((o) => ({
        sequence: o.sequence,
        planned_start: new Date(o.planned_start).toISOString(),
        state: o.state,
        appointment_id: o.appointment_id ? binToUuid(o.appointment_id) : null,
        alternatives: parseAlternatives(o.conflict_alternatives),
        conflict_deadline: o.conflict_deadline ? new Date(o.conflict_deadline).toISOString() : null,
      })),
    branch_id: binToUuid(series.branch_id),
    consumer_id: binToUuid(series.consumer_id),
    professional_id: v.professional_id ? binToUuid(v.professional_id) : null,
    professional_ends_on: series.professional_ends_on ? dateOnly(series.professional_ends_on) : null,
    item_kind: v.item_kind,
    item_id: binToUuid(v.item_id),
    local_time: v.local_time,
    weekday: v.weekday,
    timezone: v.timezone,
    paused_until: series.paused_until ? new Date(series.paused_until).toISOString() : null,
    end_reason: series.end_reason,
    price_notice: series.price_notice_at
      ? {
          notified_at: new Date(series.price_notice_at).toISOString(),
          new_terms_from: newTermsFrom(new Date(series.price_notice_at)).toISOString(),
          can_end_without_fees: series.state !== 'ended' && canEndWithoutFees(series),
        }
      : null,
  };
}

async function viewsFor(tenant: Kysely<SchedulingTenantDb>, rows: readonly SeriesRow[]): Promise<SeriesView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.series_id);
  const versions = (await tenant.selectFrom('scheduling_series_rule_version').selectAll().where('series_id', 'in', ids).execute()) as RuleVersionRow[];
  const occs = await tenant.selectFrom('scheduling_series_occurrence').selectAll().where('series_id', 'in', ids).execute();
  return rows.map((r) =>
    buildSeriesView(
      r,
      versions.filter((v) => Buffer.compare(v.series_id, r.series_id) === 0),
      occs.filter((o) => Buffer.compare(o.series_id, r.series_id) === 0),
    ),
  );
}

export async function getSeriesView(tenant: Kysely<SchedulingTenantDb>, seriesId: string): Promise<SeriesView | null> {
  const row = await tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(seriesId)).executeTakeFirst();
  if (!row) return null;
  return (await viewsFor(tenant, [row]))[0] ?? null;
}

/** Minhas séries (C14/W16): as do consumidor no tenant, mais recentes primeiro. */
export async function listConsumerSeries(tenant: Kysely<SchedulingTenantDb>, consumerId: string): Promise<SeriesView[]> {
  const rows = await tenant
    .selectFrom('scheduling_series')
    .selectAll()
    .where('consumer_id', '=', uuidToBin(consumerId))
    .orderBy('created_at', 'desc')
    .limit(50)
    .execute();
  return viewsFor(tenant, rows);
}

/** Gestão de séries da filial (P06), com os filtros do contrato `listBranchSeries`. */
export async function listBranchSeries(
  tenant: Kysely<SchedulingTenantDb>,
  input: {
    readonly branchId: string;
    readonly state?: SeriesState | undefined;
    readonly professionalId?: string | undefined;
    readonly inConflict?: boolean | undefined;
  },
): Promise<SeriesView[]> {
  let q = tenant.selectFrom('scheduling_series').selectAll().where('branch_id', '=', uuidToBin(input.branchId));
  if (input.state) q = q.where('state', '=', input.state);
  const rows = await q.orderBy('created_at', 'desc').limit(200).execute();
  let views = await viewsFor(tenant, rows);
  if (input.professionalId) views = views.filter((v) => v.professional_id === input.professionalId);
  if (input.inConflict !== undefined) views = views.filter((v) => v.occurrences.some((o) => o.state === 'in_conflict') === input.inConflict);
  return views;
}

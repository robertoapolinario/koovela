import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';
import { notFound, publishEvent, reachesBranch, type Caller } from '../business/context.ts';
import { holidaySuggestions } from './holidays.ts';

/**
 * Horário de funcionamento e exceções (spec 005, T055; research R8; REQ-NEG-030..033):
 *   - semana em hora local (`TIME`) + fuso IANA da filial (horário de parede, não instante);
 *   - um ou mais intervalos por dia, sem sobreposição; exceção por data prevalece sobre a semana;
 *   - mudar o horário nunca cancela agendamento: informa quantos ficam fora (contrato de consulta da
 *     009; até lá, `null` = "não disponível") e publica `tenancy.branch.hours_changed.v1` (008/009);
 *   - o Gerente edita só as filiais do escopo; outra filial responde 404 (REQ-NEG-070).
 */
export interface Interval {
  readonly start: string;
  readonly end: string;
}
export interface OpeningHours {
  readonly timezone: string;
  readonly weekly: { readonly weekday: number; readonly intervals: Interval[] }[];
  readonly exceptions: { readonly date: string; readonly kind: 'closed' | 'special_hours'; readonly intervals: Interval[]; readonly source: 'suggested_holiday' | 'manual'; readonly holiday_code?: string | null | undefined; readonly confirmed?: boolean | undefined }[];
}

/** Agendamentos futuros fora do novo horário (porta da spec 009; até ela existir, `null`). */
export type OutsideCounter = (tenantId: string, branchId: string, hours: OpeningHours) => Promise<number | null>;
export const noAppointmentsYet: OutsideCounter = async () => null;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const toTime = (h: string) => `${h}:00`;
const fromTime = (t: string) => t.slice(0, 5);
const dateOf = (d: string | Date) => (typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return /^[A-Za-z_]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.test(tz);
  } catch {
    return false;
  }
}

export function assertIntervals(intervals: readonly Interval[]): void {
  const sorted = [...intervals].sort((a, b) => a.start.localeCompare(b.start));
  for (const [i, x] of sorted.entries()) {
    if (!HHMM.test(x.start) || !HHMM.test(x.end) || x.start >= x.end) throw new AppError('tenancy.hours_invalid', 422);
    const prev = sorted[i - 1];
    if (prev && prev.end > x.start) throw new AppError('tenancy.hours_overlap', 422);
  }
}

async function branchFor(tenant: Kysely<TenantSchemaDb>, c: Caller, branchId: string) {
  if (!reachesBranch(c, branchId)) throw notFound();
  const b = await tenant.selectFrom('tenancy_branch').select(['branch_id', 'timezone', 'hours_version', 'state', 'state_code', 'city']).where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
  if (!b) throw notFound();
  return b;
}

export async function getOpeningHours(tenant: Kysely<TenantSchemaDb>, c: Caller, branchId: string): Promise<OpeningHours & { version: number }> {
  const b = await branchFor(tenant, c, branchId);
  return readHours(tenant, branchId, b.timezone, Number(b.hours_version));
}

export async function readHours(tenant: Kysely<TenantSchemaDb>, branchId: string, timezone: string, version = 0): Promise<OpeningHours & { version: number }> {
  const rows = await tenant.selectFrom('tenancy_opening_hours').selectAll().where('branch_id', '=', uuidToBin(branchId)).orderBy('weekday').orderBy('start_local').execute();
  const ex = await tenant.selectFrom('tenancy_hours_exception').selectAll().where('branch_id', '=', uuidToBin(branchId)).orderBy('date').execute();
  const weekly = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, intervals: rows.filter((r) => Number(r.weekday) === weekday).map((r) => ({ start: fromTime(String(r.start_local)), end: fromTime(String(r.end_local)) })) }));
  return {
    timezone,
    version,
    weekly,
    exceptions: ex.map((e) => ({
      date: dateOf(e.date),
      kind: e.kind,
      intervals: (typeof e.intervals === 'string' ? JSON.parse(e.intervals) : e.intervals) as Interval[],
      source: e.source,
      holiday_code: e.holiday_code,
      confirmed: Boolean(Number(e.confirmed)),
    })),
  };
}

/** Grava semana e exceções (substitui as anteriores) num só passo. */
export async function writeHours(trx: Kysely<TenantSchemaDb>, branchId: string, hours: Omit<OpeningHours, 'timezone'>): Promise<void> {
  const id = uuidToBin(branchId);
  await trx.deleteFrom('tenancy_opening_hours').where('branch_id', '=', id).execute();
  for (const d of hours.weekly) {
    if (d.weekday < 1 || d.weekday > 7) throw new AppError('tenancy.hours_invalid', 422);
    assertIntervals(d.intervals);
    for (const i of d.intervals) await trx.insertInto('tenancy_opening_hours').values({ branch_id: id, weekday: d.weekday, start_local: toTime(i.start), end_local: toTime(i.end) }).execute();
  }
  await trx.deleteFrom('tenancy_hours_exception').where('branch_id', '=', id).execute();
  const days = new Set<string>();
  for (const e of hours.exceptions) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.date) || days.has(e.date)) throw new AppError('tenancy.hours_invalid', 422);
    days.add(e.date);
    if (e.kind === 'special_hours') {
      if (e.intervals.length === 0) throw new AppError('tenancy.hours_invalid', 422);
      assertIntervals(e.intervals);
    }
    await trx
      .insertInto('tenancy_hours_exception')
      .values({ exception_id: uuidToBin(newId()), branch_id: id, date: e.date, kind: e.kind, intervals: JSON.stringify(e.kind === 'closed' ? [] : e.intervals), source: e.source, holiday_code: e.holiday_code ?? null, confirmed: e.confirmed ?? e.source === 'manual' })
      .execute();
  }
}

export async function setOpeningHours(
  deps: { readonly tenant: Kysely<TenantSchemaDb>; readonly outside?: OutsideCounter; readonly now?: () => Date },
  c: Caller,
  branchId: string,
  hours: OpeningHours,
): Promise<{ appointments_outside: number | null; version: number }> {
  const b = await branchFor(deps.tenant, c, branchId);
  if (!validTimezone(hours.timezone)) throw new AppError('tenancy.timezone_invalid', 422);
  const version = Number(b.hours_version) + 1;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: hours.timezone }).format(deps.now?.() ?? new Date());
  await deps.tenant.transaction().execute(async (trx) => {
    await writeHours(trx, branchId, hours);
    await trx.updateTable('tenancy_branch').set({ timezone: hours.timezone, hours_version: version, updated_at: new Date() }).where('branch_id', '=', uuidToBin(branchId)).execute();
    await publishEvent(trx, 'tenancy.branch.hours_changed.v1', { branch_id: branchId, effective_from: today, version }, c);
  });
  // Nada é cancelado: só a contagem informativa (SC-008).
  return { appointments_outside: await (deps.outside ?? noAppointmentsYet)(c.tenantId, branchId, hours), version };
}

export async function getHolidaySuggestions(tenant: Kysely<TenantSchemaDb>, c: Caller, branchId: string, year: number) {
  const b = await branchFor(tenant, c, branchId);
  return holidaySuggestions(year, { state: b.state_code, city: b.city });
}

/** Feriados nacionais (e da UF) do ano corrente e do seguinte como sugestões a confirmar (US5 cenário 2). */
export async function suggestHolidays(trx: Kysely<TenantSchemaDb>, branchId: string, where: { readonly state?: string | null; readonly city?: string | null }, now = new Date()): Promise<number> {
  const y = now.getUTCFullYear();
  const today = now.toISOString().slice(0, 10);
  let n = 0;
  for (const h of [...holidaySuggestions(y, where), ...holidaySuggestions(y + 1, where)]) {
    if (h.date < today) continue;
    await trx
      .insertInto('tenancy_hours_exception')
      .values({ exception_id: uuidToBin(newId()), branch_id: uuidToBin(branchId), date: h.date, kind: 'closed', intervals: '[]', source: 'suggested_holiday', holiday_code: h.holiday_code, confirmed: false })
      .ignore()
      .execute();
    n += 1;
  }
  return n;
}

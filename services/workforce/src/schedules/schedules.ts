import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { WorkforceTenantDb } from '../db.ts';
import { loadProfessional } from '../professionals/professionals.ts';
import type { OpeningHoursView, WorkforcePorts } from '../ports.ts';
import { loadBranchShifts } from '../swaps/effective-shift.ts';
import { datesBetweenUtc, intersectIntervals, localDateTimeToUtc, mergeIntervals, subtractIntervals, weekdayIsoOf, type UtcInterval } from '../tz.ts';

/**
 * Escalas de trabalho, detecção de sobreposição entre filiais (D52) e cálculo de
 * `work-intervals` em UTC (REQ-EQP-020..024).
 */
export interface ScheduleIntervalInput {
  readonly weekday: number;
  readonly start: string;
  readonly end: string;
}

export interface ScheduleItemView {
  readonly schedule_id: string;
  readonly professional_id: string;
  readonly branch_id: string;
  readonly valid_from: string;
  readonly valid_to: string | null;
  readonly intervals: ScheduleIntervalInput[];
}

export interface ScheduleDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly now?: (() => Date) | undefined;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateStr = (d: string | Date | null): string | null => (d === null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const hhmm = (t: string): string => t.slice(0, 5);
const intervalsOverlap = (a: { start: string; end: string }, b: { start: string; end: string }): boolean => a.start < b.end && b.start < a.end;
const datesOverlap = (aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean =>
  (aTo ?? '9999-12-31') >= bFrom && (bTo ?? '9999-12-31') >= aFrom;

function validateIntervals(intervals: readonly ScheduleIntervalInput[]): void {
  const byDay = new Map<number, ScheduleIntervalInput[]>();
  for (const x of intervals) {
    if (x.weekday < 1 || x.weekday > 7 || !HHMM.test(x.start) || !HHMM.test(x.end) || x.start >= x.end) {
      throw new AppError('workforce.schedule_invalid', 422);
    }
    const list = byDay.get(x.weekday) ?? [];
    for (const prev of list) {
      if (intervalsOverlap(prev, x)) throw new AppError('workforce.schedule_overlap', 409);
    }
    list.push(x);
    byDay.set(x.weekday, list);
  }
}

async function resolveHoursForBranch(deps: ScheduleDeps, tenantId: string, branchId: string): Promise<OpeningHoursView | null> {
  const cached = await deps.tenant.selectFrom('workforce_branch_hours_view').selectAll().where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
  if (cached) {
    return {
      timezone: cached.timezone,
      version: Number(cached.version),
      weekly: (typeof cached.weekly_json === 'string' ? JSON.parse(cached.weekly_json) : cached.weekly_json) as OpeningHoursView['weekly'],
      exceptions: (typeof cached.exceptions_json === 'string' ? JSON.parse(cached.exceptions_json) : cached.exceptions_json) as OpeningHoursView['exceptions'],
    };
  }
  const live = await deps.ports.tenancy.getBranchHours({ tenantId, branchId });
  if (live) {
    const br = await deps.tenant.selectFrom('workforce_branch_ref').select('business_id').where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
    const bizId = br ? binToUuid(br.business_id) : branchId;
    await deps.tenant
      .insertInto('workforce_branch_hours_view')
      .values({
        branch_id: uuidToBin(branchId),
        business_id: uuidToBin(bizId),
        timezone: live.timezone,
        weekly_json: JSON.stringify(live.weekly),
        exceptions_json: JSON.stringify(live.exceptions),
        version: live.version,
      })
      .ignore()
      .execute();
  }
  return live;
}

export async function listSchedules(tenant: Kysely<WorkforceTenantDb>, c: Caller, professionalId: string, branchId?: string): Promise<ScheduleItemView[]> {
  await loadProfessional(tenant, c, professionalId);
  if (branchId && !reachesBranch(c, branchId)) throw notFound();
  let q = tenant
    .selectFrom('workforce_schedule')
    .selectAll()
    .where('professional_id', '=', uuidToBin(professionalId))
    .orderBy('valid_from', 'desc')
    .orderBy('schedule_id', 'desc');
  if (branchId) q = q.where('branch_id', '=', uuidToBin(branchId));
  const rows = await q.execute();
  const visible = rows.filter((r) => reachesBranch(c, binToUuid(r.branch_id)));
  if (visible.length === 0) return [];
  const intervals = await tenant
    .selectFrom('workforce_schedule_interval')
    .selectAll()
    .where('schedule_id', 'in', visible.map((v) => v.schedule_id))
    .orderBy('weekday')
    .orderBy('start_local')
    .execute();
  return visible.map((s) => ({
    schedule_id: binToUuid(s.schedule_id),
    professional_id: professionalId,
    branch_id: binToUuid(s.branch_id),
    valid_from: dateStr(s.valid_from)!,
    valid_to: dateStr(s.valid_to),
    intervals: intervals
      .filter((i) => i.schedule_id.equals(s.schedule_id))
      .map((i) => ({ weekday: i.weekday, start: hhmm(String(i.start_local)), end: hhmm(String(i.end_local)) })),
  }));
}

export async function createSchedule(
  deps: ScheduleDeps,
  c: Caller,
  professionalId: string,
  input: {
    readonly branch_id: string;
    readonly valid_from: string;
    readonly valid_to?: string | null | undefined;
    readonly intervals: readonly ScheduleIntervalInput[];
    readonly dry_run?: boolean | undefined;
  },
) {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  const pro = await loadProfessional(deps.tenant, c, professionalId);
  if (!reachesBranch(c, input.branch_id)) throw notFound();
  if (input.valid_to && input.valid_to < input.valid_from) throw new AppError('workforce.schedule_invalid', 422);
  validateIntervals(input.intervals);

  const proBin = uuidToBin(professionalId);
  const brBin = uuidToBin(input.branch_id);

  // D52: garante que um profissional em múltiplas filiais não tenha horários sobrepostos em outro endereço.
  const otherSchedules = await deps.tenant
    .selectFrom('workforce_schedule')
    .selectAll()
    .where('professional_id', '=', proBin)
    .where('branch_id', '!=', brBin)
    .execute();

  const overlappingOther = otherSchedules.filter((s) => datesOverlap(dateStr(s.valid_from)!, dateStr(s.valid_to), input.valid_from, input.valid_to ?? null));
  if (overlappingOther.length > 0 && input.intervals.length > 0) {
    const otherInts = await deps.tenant
      .selectFrom('workforce_schedule_interval')
      .selectAll()
      .where('schedule_id', 'in', overlappingOther.map((s) => s.schedule_id))
      .execute();
    for (const ni of input.intervals) {
      for (const oi of otherInts) {
        if (oi.weekday === ni.weekday && intervalsOverlap(ni, { start: hhmm(String(oi.start_local)), end: hhmm(String(oi.end_local)) })) {
          throw new AppError('workforce.schedule_overlap', 409);
        }
      }
    }
  }

  const branchHours = await resolveHoursForBranch(deps, c.tenantId, input.branch_id);
  const branchHoursEmpty = !branchHours || branchHours.weekly.every((d) => d.intervals.length === 0);
  let outsideOpeningHours = false;
  if (branchHours && !branchHoursEmpty) {
    for (const i of input.intervals) {
      const day = branchHours.weekly.find((d) => d.weekday === i.weekday);
      const fits = day?.intervals.some((bi) => i.start >= bi.start && i.end <= bi.end) ?? false;
      if (!fits) {
        outsideOpeningHours = true;
        break;
      }
    }
  } else {
    outsideOpeningHours = branchHoursEmpty && input.intervals.length > 0;
  }

  const now = deps.now?.() ?? new Date();
  const fromUtc = new Date(`${input.valid_from}T00:00:00.000Z`);
  const affectedAppointments = await deps.ports.appointments.countFutureForProfessional({
    tenantId: c.tenantId,
    professionalId,
    branchId: input.branch_id,
    fromUtc: fromUtc > now ? fromUtc : now,
  });

  if (input.dry_run) {
    return {
      outside_opening_hours: outsideOpeningHours,
      branch_hours_empty: branchHoursEmpty,
      affected_appointments: affectedAppointments,
    };
  }

  const scheduleId = newId();
  const schedBin = uuidToBin(scheduleId);

  await deps.tenant.transaction().execute(async (trx) => {
    // Garante vínculo com a filial caso ainda não exista (para Proprietário multi-filial)
    await trx.insertInto('workforce_professional_branch').values({ professional_id: proBin, branch_id: brBin }).ignore().execute();
    await trx
      .insertInto('workforce_schedule')
      .values({
        schedule_id: schedBin,
        professional_id: proBin,
        branch_id: brBin,
        valid_from: input.valid_from,
        valid_to: input.valid_to ?? null,
      })
      .execute();
    for (const i of input.intervals) {
      await trx
        .insertInto('workforce_schedule_interval')
        .values({
          interval_id: uuidToBin(newId()),
          schedule_id: schedBin,
          weekday: i.weekday,
          start_local: `${i.start}:00`,
          end_local: `${i.end}:00`,
        })
        .execute();
    }
    await publishEvent(
      trx,
      'workforce.professional.availability_set.v1',
      { professional_id: professionalId, business_id: pro.business_id, branch_ids: [input.branch_id] },
      c,
    );
    await publishEvent(
      trx,
      'workforce.availability.changed.v1',
      {
        professional_id: professionalId,
        branch_id: input.branch_id,
        from: fromUtc.toISOString(),
        to: new Date(fromUtc.getTime() + 90 * 86_400_000).toISOString(),
        cause: 'schedule',
      },
      c,
    );
    await auditAction(trx, c, {
      action: 'workforce.schedule.update',
      target: { type: 'schedule', id: scheduleId },
      details: { professional_id: professionalId, branch_id: input.branch_id, valid_from: input.valid_from },
    });
  });

  return {
    schedule: {
      schedule_id: scheduleId,
      professional_id: professionalId,
      branch_id: input.branch_id,
      valid_from: input.valid_from,
      valid_to: input.valid_to ?? null,
      intervals: [...input.intervals],
    },
    outside_opening_hours: outsideOpeningHours,
    branch_hours_empty: branchHoursEmpty,
    affected_appointments: affectedAppointments,
  };
}

export async function deleteSchedule(deps: ScheduleDeps, c: Caller, professionalId: string, scheduleId: string): Promise<void> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  await loadProfessional(deps.tenant, c, professionalId);
  if (!/^[0-9a-f-]{36}$/i.test(scheduleId)) throw notFound();
  const s = await deps.tenant
    .selectFrom('workforce_schedule')
    .selectAll()
    .where('schedule_id', '=', uuidToBin(scheduleId))
    .where('professional_id', '=', uuidToBin(professionalId))
    .executeTakeFirst();
  if (!s || !reachesBranch(c, binToUuid(s.branch_id))) throw notFound();

  const branchId = binToUuid(s.branch_id);
  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.deleteFrom('workforce_schedule').where('schedule_id', '=', s.schedule_id).execute();
    await publishEvent(
      trx,
      'workforce.availability.changed.v1',
      {
        professional_id: professionalId,
        branch_id: branchId,
        from: now.toISOString(),
        to: new Date(now.getTime() + 90 * 86_400_000).toISOString(),
        cause: 'schedule',
      },
      c,
    );
    await auditAction(trx, c, {
      action: 'workforce.schedule.update',
      target: { type: 'schedule', id: scheduleId },
      details: { deleted: true, professional_id: professionalId },
    });
  });
}

/**
 * Intervalos líquidos de atendimento em UTC (REQ-EQP-023):
 * (escala vigente, com as trocas aprovadas, ∩ horário efetivo da filial) − (folgas aprovadas/diretas + bloqueios).
 */
export async function getWorkIntervals(
  deps: ScheduleDeps,
  tenantId: string,
  professionalId: string,
  branchId: string,
  fromIso: string,
  toIso: string,
): Promise<{ version: string; intervals: { start: string; end: string }[] }> {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) {
    throw new AppError('platform.validation', 422);
  }

  const proBin = uuidToBin(professionalId);
  const brBin = uuidToBin(branchId);
  const pro = await deps.tenant.selectFrom('workforce_professional').select(['professional_id', 'state']).where('professional_id', '=', proBin).executeTakeFirst();
  if (!pro) throw notFound();
  if (pro.state !== 'active') return { version: 'ended', intervals: [] };

  const branchHours = await resolveHoursForBranch(deps, tenantId, branchId);
  const timezone = branchHours?.timezone ?? 'America/Sao_Paulo';

  const schedules = await deps.tenant
    .selectFrom('workforce_schedule')
    .selectAll()
    .where('professional_id', '=', proBin)
    .where('branch_id', '=', brBin)
    .orderBy('valid_from', 'desc')
    .orderBy('schedule_id', 'desc')
    .execute();
  const engagement = await deps.tenant.selectFrom('workforce_engagement').select('end_date').where('professional_id', '=', proBin).where('state', '=', 'active').where('end_requested_by', 'is not', null).executeTakeFirst();
  const lastDate = dateStr(engagement?.end_date ?? null);
  const dates = datesBetweenUtc(from, to, timezone).filter((d) => lastDate === null || d <= lastDate);
  const shifts = dates.length
    ? await loadBranchShifts(deps.tenant, { professionalId: proBin, branchId: brBin, fromDate: dates[0]!, toDate: dates.at(-1)! })
    : { swapsVersion: 0, shiftOn: () => [] };
  if (schedules.length === 0 && shifts.swapsVersion === 0) return { version: `v${branchHours?.version ?? 0}`, intervals: [] };
  const rawWorking: UtcInterval[] = [];

  for (const dateIso of dates) {
    const weekday = weekdayIsoOf(dateIso);
    const proInts = mergeIntervals(
      shifts.shiftOn(proBin, dateIso).map((i) => ({
        start: localDateTimeToUtc(dateIso, i.start, timezone),
        end: localDateTimeToUtc(dateIso, i.end, timezone),
      })),
    );
    if (proInts.length === 0) continue;

    if (!branchHours) {
      rawWorking.push(...proInts);
      continue;
    }

    const ex = branchHours.exceptions.find((e) => e.date === dateIso);
    let brLocalIntervals: readonly { start: string; end: string }[];
    if (ex) {
      brLocalIntervals = ex.kind === 'closed' ? [] : ex.intervals;
    } else {
      brLocalIntervals = branchHours.weekly.find((w) => w.weekday === weekday)?.intervals ?? [];
    }
    if (brLocalIntervals.length === 0) continue;

    const brUtc = brLocalIntervals.map((bi) => ({
      start: localDateTimeToUtc(dateIso, bi.start, timezone),
      end: localDateTimeToUtc(dateIso, bi.end, timezone),
    }));
    rawWorking.push(...intersectIntervals(proInts, brUtc));
  }

  // Subtrai folgas aprovadas, lançamentos diretos e bloqueios
  const timeOffs = await deps.tenant
    .selectFrom('workforce_time_off')
    .select(['starts_at', 'ends_at'])
    .where('professional_id', '=', proBin)
    .where('state', 'in', ['approved', 'direct'])
    .where('ends_at', '>', from)
    .where('starts_at', '<', to)
    .execute();

  const blocked: UtcInterval[] = timeOffs.map((t) => ({ start: new Date(t.starts_at), end: new Date(t.ends_at) }));
  const clamped = intersectIntervals(subtractIntervals(rawWorking, blocked), [{ start: from, end: to }]);
  const maxUpdated = schedules.reduce((max, s) => Math.max(max, new Date(s.updated_at).getTime()), 0);
  const overlays = `${shifts.swapsVersion > 0 ? `-t${shifts.swapsVersion}` : ''}${lastDate ? `-e${lastDate}` : ''}`;
  return {
    version: `s${maxUpdated}-h${branchHours?.version ?? 0}${overlays}`,
    intervals: clamped.map((i) => ({ start: i.start.toISOString(), end: i.end.toISOString() })),
  };
}

/** Verifica folgas aprovadas ou bloqueios diretos que interceptam `[from, to)` (uso interno no encaixe da spec 008). */
export async function checkTimeOffConflict(
  tenant: Kysely<WorkforceTenantDb>,
  professionalId: string,
  fromIso: string,
  toIso: string,
): Promise<{
  readonly has_conflict: boolean;
  readonly items: { readonly time_off_id: string; readonly starts_at: string; readonly ends_at: string; readonly kind: string; readonly state: 'approved' | 'direct' }[];
}> {
  if (!/^[0-9a-f-]{36}$/i.test(professionalId)) throw notFound();
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to.getTime() <= from.getTime()) {
    throw new AppError('platform.validation', 422);
  }
  const proBin = uuidToBin(professionalId);
  const pro = await tenant.selectFrom('workforce_professional').select('professional_id').where('professional_id', '=', proBin).executeTakeFirst();
  if (!pro) throw notFound();

  const rows = await tenant
    .selectFrom('workforce_time_off')
    .select(['time_off_id', 'starts_at', 'ends_at', 'kind', 'state'])
    .where('professional_id', '=', proBin)
    .where('state', 'in', ['approved', 'direct'])
    .where('ends_at', '>', from)
    .where('starts_at', '<', to)
    .orderBy('starts_at')
    .execute();

  const items = rows.map((r) => ({
    time_off_id: binToUuid(r.time_off_id),
    starts_at: new Date(r.starts_at).toISOString(),
    ends_at: new Date(r.ends_at).toISOString(),
    kind: r.kind,
    state: r.state as 'approved' | 'direct',
  }));
  return { has_conflict: items.length > 0, items };
}

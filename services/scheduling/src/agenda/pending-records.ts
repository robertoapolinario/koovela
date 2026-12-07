import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { resolveDisplayMeta } from '../appointments/view.ts';
import type { AppointmentRow } from '../appointments/transition.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';

export interface PendingRecordItemView {
  readonly appointment_id: string;
  readonly local_date: string;
  readonly resolution: string | null;
  readonly start_at: string;
  readonly professional_id: string;
  readonly service_name: string;
}

function localDateIso(d: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/**
 * Varredura de fim do dia (fuso local da filial) para agendamentos `CONFIRMADO` sem check-in (T049; REQ-AGE-061).
 */
export async function sweepPendingRecordsForTenant(
  deps: { readonly tenant: Kysely<SchedulingTenantDb>; readonly now?: (() => Date) | undefined },
): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.tenant
    .selectFrom('scheduling_appointment')
    .select(['appointment_id', 'start_at', 'timezone'])
    .where('state', '=', 'CONFIRMADO')
    .where('checked_in_at', 'is', null)
    .where('end_at', '<=', now)
    .limit(500)
    .execute();

  let added = 0;
  for (const r of rows) {
    const localDate = localDateIso(new Date(r.start_at), r.timezone || 'America/Sao_Paulo');
    const res = await deps.tenant
      .insertInto('scheduling_pending_record')
      .values({
        appointment_id: r.appointment_id,
        local_date: new Date(`${localDate}T00:00:00.000Z`),
        resolution: null,
        resolved_by: null,
        resolved_at: null,
      })
      .ignore()
      .executeTakeFirst();
    added += Number(res.numInsertedOrUpdatedRows ?? 0n);
  }
  return added;
}

export async function listPendingRecords(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
    readonly ports: SchedulingPorts;
  },
  input: { readonly tenantId: string; readonly caller: Caller; readonly branchId?: string | undefined },
): Promise<PendingRecordItemView[]> {
  if (input.branchId && !reachesBranch(input.caller, input.branchId)) {
    throw new AppError('authz.forbidden', 403);
  }

  let q = deps.tenant
    .selectFrom('scheduling_pending_record as pr')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'pr.appointment_id')
    .selectAll('a')
    .select(['pr.local_date as pr_local_date', 'pr.resolution as pr_resolution'])
    .where('pr.resolution', 'is', null)
    .orderBy('a.start_at', 'asc');

  if (input.branchId) {
    q = q.where('a.branch_id', '=', uuidToBin(input.branchId));
  }

  const rows = await q.execute();
  const items: PendingRecordItemView[] = [];
  for (const r of rows) {
    const branchId = binToUuid(r.branch_id);
    if (!reachesBranch(input.caller, branchId)) continue;
    const meta = await resolveDisplayMeta(
      { ports: deps.ports, projections: deps.projections },
      { tenantId: input.tenantId, row: r as unknown as AppointmentRow },
    );
    const ld = r.pr_local_date instanceof Date ? r.pr_local_date.toISOString().slice(0, 10) : String(r.pr_local_date).slice(0, 10);
    items.push({
      appointment_id: binToUuid(r.appointment_id),
      local_date: ld,
      resolution: r.pr_resolution,
      start_at: new Date(r.start_at).toISOString(),
      professional_id: binToUuid(r.professional_id),
      service_name: meta.serviceName,
    });
  }
  return items;
}

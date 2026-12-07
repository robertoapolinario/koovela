import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingTenantDb } from '../db.ts';

export interface AppointmentHistoryItem {
  readonly transition_id: string;
  readonly from_state: string | null;
  readonly to_state: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly origin: string;
  readonly reason: string | null;
  readonly occurred_at: string;
}

export async function getAppointmentHistory(
  tenant: Kysely<SchedulingTenantDb>,
  input: { readonly caller: Caller; readonly appointmentId: string },
): Promise<{ readonly appointment_id: string; readonly transitions: AppointmentHistoryItem[] }> {
  const apptBin = uuidToBin(input.appointmentId);
  const appt = await tenant
    .selectFrom('scheduling_appointment')
    .select(['branch_id'])
    .where('appointment_id', '=', apptBin)
    .executeTakeFirst();

  if (!appt) {
    throw new AppError('scheduling.appointment_not_found', 404);
  }
  if (!reachesBranch(input.caller, binToUuid(appt.branch_id))) {
    throw new AppError('authz.forbidden', 403);
  }

  const rows = await tenant
    .selectFrom('scheduling_appointment_transition')
    .selectAll()
    .where('appointment_id', '=', apptBin)
    .orderBy('occurred_at', 'asc')
    .execute();

  return {
    appointment_id: input.appointmentId,
    transitions: rows.map((r) => ({
      transition_id: binToUuid(r.transition_id),
      from_state: r.from_state,
      to_state: r.to_state,
      actor_type: r.actor_type,
      actor_id: binToUuid(r.actor_id),
      origin: r.origin,
      reason: r.reason,
      occurred_at: new Date(r.occurred_at).toISOString(),
    })),
  };
}

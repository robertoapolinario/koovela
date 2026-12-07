import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { decrementFutureCounter } from './counters.ts';
import { transitionAppointment, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

const CHECK_IN_EARLY_LIMIT_MS = 30 * 60_000;

export interface AttendanceDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly now?: (() => Date) | undefined;
}

/**
 * Check-in do atendimento (`CONFIRMADO` → `EM_ATENDIMENTO`) (T048; REQ-AGE-050/052):
 * permitido até 30 min antes do horário agendado; registra `recorded_offline` e resolve pendência de registro.
 */
export async function checkInAppointment(
  deps: AttendanceDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly appointmentId: string;
    readonly recordedAtIso?: string | null | undefined;
    readonly recordedOffline?: boolean | undefined;
    readonly correlationId: string;
  },
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const recordedAt = input.recordedAtIso ? new Date(input.recordedAtIso) : now;
  const effectiveAt = input.recordedOffline ? recordedAt : now;
  const apptBin = uuidToBin(input.appointmentId);

  const txResult = await deps.tenant.transaction().execute(async (trx) => {
    const row = (await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .forUpdate()
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    if (!reachesBranch(input.caller, binToUuid(row.branch_id))) throw new AppError('authz.forbidden', 403);

    const startMs = new Date(row.start_at).getTime();
    if (startMs - effectiveAt.getTime() > CHECK_IN_EARLY_LIMIT_MS) {
      throw new AppError('scheduling.check_in_too_early', 409);
    }

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId: input.tenantId,
      row,
      toState: 'EM_ATENDIMENTO',
      actorType: 'staff',
      actorId: input.caller.accountId,
      origin: input.caller.roles.includes('professional') ? 'pro_app' : 'staff_panel',
      occurredAt: effectiveAt,
      correlationId: input.correlationId,
      extraPatch: {
        checked_in_at: effectiveAt,
        recorded_offline: Boolean(input.recordedOffline || Number(row.recorded_offline)),
      },
    });

    await trx
      .updateTable('scheduling_pending_record')
      .set({ resolution: 'checked_in_late', resolved_by: uuidToBin(input.caller.accountId), resolved_at: now })
      .where('appointment_id', '=', apptBin)
      .where('resolution', 'is', null)
      .execute();

    return { updatedRow, eventType };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(txResult.updatedRow.consumer_id),
    tenantId: input.tenantId,
    appointmentId: input.appointmentId,
    state: 'EM_ATENDIMENTO',
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: binToUuid(txResult.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: 'EM_ATENDIMENTO',
    eventType: txResult.eventType,
    occurredAt: effectiveAt,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId: input.tenantId, row: txResult.updatedRow },
  );
  return buildAppointmentView(deps.tenant, txResult.updatedRow, meta);
}

/**
 * Check-out do atendimento (`EM_ATENDIMENTO` → `CONCLUIDO`) (T048; REQ-AGE-051/052):
 * valida valor mínimo em serviços `"a partir de"`, grava valor final, trava em `scheduling_appointment_concluded_lock`
 * e decrementa contador de agendamentos futuros se aplicável.
 */
export async function checkOutAppointment(
  deps: AttendanceDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly appointmentId: string;
    readonly finalAmountCents?: bigint | null | undefined;
    readonly recordedAtIso?: string | null | undefined;
    readonly recordedOffline?: boolean | undefined;
    readonly correlationId: string;
  },
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const recordedAt = input.recordedAtIso ? new Date(input.recordedAtIso) : now;
  const effectiveAt = input.recordedOffline ? recordedAt : now;
  const apptBin = uuidToBin(input.appointmentId);

  const preRow = (await deps.tenant
    .selectFrom('scheduling_appointment')
    .select(['item_kind', 'item_id', 'branch_id', 'start_at', 'price_snapshot_cents'])
    .where('appointment_id', '=', apptBin)
    .executeTakeFirst()) as Pick<AppointmentRow, 'item_kind' | 'item_id' | 'branch_id' | 'start_at' | 'price_snapshot_cents'> | undefined;

  if (!preRow) throw new AppError('scheduling.appointment_not_found', 404);

  let priceKind: 'fixed' | 'from' = 'fixed';
  if (preRow.item_kind === 'service') {
    const svc = await deps.ports.catalog
      .getServiceVersionAt({
        tenantId: input.tenantId,
        serviceId: binToUuid(preRow.item_id),
        branchId: binToUuid(preRow.branch_id),
        at: new Date(preRow.start_at),
      })
      .catch(() => null);
    priceKind = svc?.price_kind ?? 'fixed';
  }

  const snapshotCents = BigInt(preRow.price_snapshot_cents);
  const finalCents = input.finalAmountCents ?? snapshotCents;
  if (priceKind === 'from' && finalCents < snapshotCents) {
    throw new AppError('scheduling.final_amount_below_minimum', 422);
  }

  const txResult = await deps.tenant.transaction().execute(async (trx) => {
    const row = (await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .forUpdate()
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    if (!reachesBranch(input.caller, binToUuid(row.branch_id))) throw new AppError('authz.forbidden', 403);

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId: input.tenantId,
      row,
      toState: 'CONCLUIDO',
      actorType: 'staff',
      actorId: input.caller.accountId,
      origin: input.caller.roles.includes('professional') ? 'pro_app' : 'staff_panel',
      occurredAt: effectiveAt,
      correlationId: input.correlationId,
      extraPatch: {
        checked_out_at: effectiveAt,
        final_amount_cents: finalCents,
        recorded_offline: Boolean(input.recordedOffline || Number(row.recorded_offline)),
      },
    });

    await decrementFutureCounter(trx, {
      businessId: binToUuid(row.business_id),
      consumerId: binToUuid(row.consumer_id),
      now,
    });

    return { updatedRow, eventType };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(txResult.updatedRow.consumer_id),
    tenantId: input.tenantId,
    appointmentId: input.appointmentId,
    state: 'CONCLUIDO',
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: binToUuid(txResult.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: 'CONCLUIDO',
    eventType: txResult.eventType,
    occurredAt: effectiveAt,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId: input.tenantId, row: txResult.updatedRow },
  );
  return buildAppointmentView(deps.tenant, txResult.updatedRow, meta);
}

import {
  assertTransition,
  eventTypeForTransition,
  StateTransitionError,
  type AppointmentEventType,
  type AppointmentState,
  type TransitionActor,
} from '@koovela/domain-appointment-state';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Selectable, Transaction, Updateable } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import { actorUuid, enqueueSchedulingEvent, requestUuid } from '../events.ts';

export type AppointmentRow = Selectable<SchedulingTenantDb['scheduling_appointment']>;

export interface TransitionEventData {
  readonly appointment_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly consumer_id: string;
  readonly professional_id: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly from_state: AppointmentState | null;
  readonly to_state: AppointmentState;
  readonly start_at: string;
  readonly end_at: string;
  readonly timezone: string;
  readonly origin: string;
  readonly channel: string;
  readonly rescheduled_from_id: string | null;
  readonly frozen: Record<string, string | null>;
  readonly price_snapshot: { readonly amount_cents: ReturnType<typeof Number>; readonly currency: string };
  readonly final_amount: { readonly amount_cents: ReturnType<typeof Number>; readonly currency: string } | null;
  readonly recorded_offline: boolean;
  readonly reason_code: string | null;
  readonly free_cancel?: boolean | undefined;
}

export function parseFrozen(v: unknown): Record<string, string | null> {
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as Record<string, string | null>;
    } catch {
      return {};
    }
  }
  return v && typeof v === 'object' ? (v as Record<string, string | null>) : {};
}

export function eventPayloadFromRow(
  row: AppointmentRow,
  fromState: AppointmentState | null,
  toState: AppointmentState,
  reasonCode: string | null,
  override?: {
    readonly professionalId?: string | undefined;
    readonly recordedOffline?: boolean | undefined;
    readonly finalAmountCents?: bigint | null | undefined;
  },
): Record<string, unknown> {
  const finalCents =
    override?.finalAmountCents !== undefined
      ? override.finalAmountCents !== null
        ? Number(override.finalAmountCents)
        : null
      : row.final_amount_cents !== null
        ? Number(row.final_amount_cents)
        : null;
  const payload: TransitionEventData = {
    appointment_id: binToUuid(row.appointment_id),
    business_id: binToUuid(row.business_id),
    branch_id: binToUuid(row.branch_id),
    consumer_id: binToUuid(row.consumer_id),
    professional_id: override?.professionalId ?? binToUuid(row.professional_id),
    item_kind: row.item_kind,
    item_id: binToUuid(row.item_id),
    from_state: fromState,
    to_state: toState,
    start_at: new Date(row.start_at).toISOString(),
    end_at: new Date(row.end_at).toISOString(),
    timezone: row.timezone,
    origin: row.origin,
    channel: row.channel,
    rescheduled_from_id: row.rescheduled_from_id ? binToUuid(row.rescheduled_from_id) : null,
    frozen: parseFrozen(row.frozen),
    price_snapshot: {
      amount_cents: Number(row.price_snapshot_cents),
      currency: row.currency,
    },
    final_amount: finalCents !== null ? { amount_cents: finalCents, currency: row.currency } : null,
    recorded_offline: override?.recordedOffline ?? Boolean(Number(row.recorded_offline)),
    reason_code: reasonCode,
  };
  return payload as unknown as Record<string, unknown>;
}

/**
 * Grava a criação inicial (`null -> RASCUNHO`) na trilha append-only e no outbox na mesma transação (T008).
 */
export async function recordDraftTransition(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly row: AppointmentRow;
    readonly actorType: TransitionActor;
    readonly actorId: string;
    readonly origin: string;
    readonly reason?: string | null | undefined;
    readonly occurredAt: Date;
    readonly correlationId: string;
  },
): Promise<{ readonly transitionId: string; readonly eventId: string }> {
  const transitionId = newId();
  const appointmentId = binToUuid(input.row.appointment_id);
  await trx
    .insertInto('scheduling_appointment_transition')
    .values({
      transition_id: uuidToBin(transitionId),
      appointment_id: input.row.appointment_id,
      from_state: null,
      to_state: 'RASCUNHO',
      actor_type: input.actorType,
      actor_id: uuidToBin(actorUuid(input.actorId)),
      origin: input.origin,
      reason: input.reason ?? null,
      occurred_at: input.occurredAt,
      correlation_id: uuidToBin(requestUuid(input.correlationId)),
    })
    .execute();

  const eventId = await enqueueSchedulingEvent(
    trx,
    'scheduling.appointment.drafted.v1',
    eventPayloadFromRow(input.row, null, 'RASCUNHO', input.reason ?? null),
    {
      tenantId: input.tenantId,
      actorType: input.actorType === 'consumer' || input.actorType === 'staff' ? 'user' : 'system',
      actorId: input.actorId,
      correlationId: input.correlationId,
    },
  );
  void appointmentId;
  return { transitionId, eventId };
}

/**
 * Executa transição validada pela máquina de estados pura, grava `scheduling_appointment_transition`,
 * protege `CONCLUIDO` com `scheduling_appointment_concluded_lock` e publica evento no outbox na mesma transação (T008; REQ-AGE-002/003/071).
 */
export async function transitionAppointment(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly row: AppointmentRow;
    readonly toState: AppointmentState;
    readonly actorType: TransitionActor;
    readonly actorId: string;
    readonly origin: string;
    readonly reason?: string | null | undefined;
    readonly reasonCode?: string | null | undefined;
    readonly elapsedSinceNoShowMs?: number | undefined;
    readonly extraPatch?: Updateable<SchedulingTenantDb['scheduling_appointment']> | undefined;
    readonly eventDataPatch?: Readonly<Record<string, unknown>> | undefined;
    readonly occurredAt: Date;
    readonly correlationId: string;
  },
): Promise<{ readonly eventType: AppointmentEventType; readonly eventId: string; readonly updatedRow: AppointmentRow }> {
  const fromState = input.row.state;
  try {
    assertTransition(fromState, input.toState, input.actorType, {
      elapsedSinceNoShowMs: input.elapsedSinceNoShowMs,
    });
  } catch (err) {
    if (err instanceof StateTransitionError) {
      if (err.code === 'no_show_correction_window_expired') {
        throw new AppError('scheduling.no_show_correction_window_expired', 409);
      }
      throw new AppError('scheduling.invalid_transition', 409);
    }
    throw err;
  }

  await trx
    .updateTable('scheduling_appointment')
    .set({
      ...(input.extraPatch ?? {}),
      state: input.toState,
      updated_at: input.occurredAt,
    })
    .where('appointment_id', '=', input.row.appointment_id)
    .execute();

  if (input.toState === 'CONCLUIDO') {
    await trx
      .insertInto('scheduling_appointment_concluded_lock')
      .values({
        appointment_id: input.row.appointment_id,
        concluded_at: input.occurredAt,
      })
      .ignore()
      .execute();
  }

  await trx
    .insertInto('scheduling_appointment_transition')
    .values({
      transition_id: uuidToBin(newId()),
      appointment_id: input.row.appointment_id,
      from_state: fromState,
      to_state: input.toState,
      actor_type: input.actorType,
      actor_id: uuidToBin(actorUuid(input.actorId)),
      origin: input.origin,
      reason: input.reason ?? null,
      occurred_at: input.occurredAt,
      correlation_id: uuidToBin(requestUuid(input.correlationId)),
    })
    .execute();

  const updatedRow = await trx
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('appointment_id', '=', input.row.appointment_id)
    .executeTakeFirstOrThrow();

  const eventType = eventTypeForTransition(fromState, input.toState);
  const eventId = await enqueueSchedulingEvent(
    trx,
    eventType,
    {
      ...eventPayloadFromRow(updatedRow, fromState, input.toState, input.reasonCode ?? input.reason ?? null),
      ...(input.eventDataPatch ?? {}),
    },
    {
      tenantId: input.tenantId,
      actorType: input.actorType === 'consumer' || input.actorType === 'staff' ? 'user' : 'system',
      actorId: input.actorId,
      correlationId: input.correlationId,
    },
  );

  return { eventType, eventId, updatedRow };
}

/** Publica troca de profissional mantendo estado atual na mesma transação. */
export async function recordProfessionalChanged(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly row: AppointmentRow;
    readonly newProfessionalId: string;
    readonly actorId: string;
    readonly origin: string;
    readonly reason: string;
    readonly occurredAt: Date;
    readonly correlationId: string;
  },
): Promise<{ readonly eventId: string; readonly updatedRow: AppointmentRow }> {
  await trx
    .updateTable('scheduling_appointment')
    .set({
      professional_id: uuidToBin(input.newProfessionalId),
      updated_at: input.occurredAt,
    })
    .where('appointment_id', '=', input.row.appointment_id)
    .execute();

  await trx
    .insertInto('scheduling_appointment_transition')
    .values({
      transition_id: uuidToBin(newId()),
      appointment_id: input.row.appointment_id,
      from_state: input.row.state,
      to_state: input.row.state,
      actor_type: 'staff',
      actor_id: uuidToBin(actorUuid(input.actorId)),
      origin: input.origin,
      reason: input.reason,
      occurred_at: input.occurredAt,
      correlation_id: uuidToBin(requestUuid(input.correlationId)),
    })
    .execute();

  const updatedRow = await trx
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('appointment_id', '=', input.row.appointment_id)
    .executeTakeFirstOrThrow();

  const eventId = await enqueueSchedulingEvent(
    trx,
    'scheduling.appointment.professional_changed.v1',
    eventPayloadFromRow(updatedRow, updatedRow.state, updatedRow.state, input.reason, {
      professionalId: input.newProfessionalId,
    }),
    {
      tenantId: input.tenantId,
      actorType: 'user',
      actorId: input.actorId,
      correlationId: input.correlationId,
    },
  );

  return { eventId, updatedRow };
}

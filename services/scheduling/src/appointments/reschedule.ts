import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { assertConsumerAction } from '../policy/app-actions.ts';
import { resolveConsumerAppointmentTenant, updateConsumerAppointmentState, upsertConsumerAppointmentIndex } from '../projections/consumer-index.ts';
import { eventPayloadFromRow, parseFrozen, transitionAppointment, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

export interface RescheduleDeps {
  readonly tenantFor: (tenantId: string) => Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface RescheduleInput {
  readonly appointmentId: string;
  readonly actorType: 'consumer' | 'staff';
  readonly actorId: string;
  readonly tenantId?: string | undefined;
  readonly caller?: Caller | undefined;
  readonly startIso: string;
  readonly professionalId?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly override?: { readonly reason: string } | undefined;
  readonly correlationId: string;
}

/**
 * Remarcação atômica (`CONFIRMADO` → antigo `REAGENDADO` + novo `CONFIRMADO`) (T020; REQ-AGE-013/034):
 * libera a ocupação anterior e cria a nova definitiva dentro da mesma transação (roll-back integral se colidir),
 * copia versões congeladas e pagamentos sem alterar o saldo de agendamentos futuros.
 */
export async function rescheduleAppointment(
  deps: RescheduleDeps,
  input: RescheduleInput,
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const startAt = new Date(input.startIso);
  if (Number.isNaN(startAt.getTime())) {
    throw new AppError('validation.failed', 400);
  }

  let tenantId: string;
  if (input.tenantId) {
    tenantId = input.tenantId;
  } else {
    const resolved = await resolveConsumerAppointmentTenant(deps.projections, input.actorId, input.appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    tenantId = resolved.tenant_id;
  }

  const tenant = deps.tenantFor(tenantId);
  const oldBin = uuidToBin(input.appointmentId);
  const newApptId = newId();
  const newBin = uuidToBin(newApptId);

  const txResult = await tenant.transaction().execute(async (trx) => {
    const oldRow = await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', oldBin)
      .forUpdate()
      .executeTakeFirst();

    if (!oldRow) {
      throw new AppError('scheduling.appointment_not_found', 404);
    }

    if (input.actorType === 'consumer') {
      if (binToUuid(oldRow.consumer_id) !== input.actorId) {
        throw new AppError('authz.forbidden', 403);
      }
    } else if (input.caller && !reachesBranch(input.caller, binToUuid(oldRow.branch_id))) {
      throw new AppError('authz.forbidden', 403);
    }

    if (oldRow.state !== 'CONFIRMADO') {
      throw new AppError('scheduling.invalid_transition', 409);
    }
    if (input.actorType === 'consumer') {
      await assertConsumerAction(trx, oldRow as AppointmentRow, now, 'reschedule');
    }

    const branchId = binToUuid(oldRow.branch_id);
    const consumerId = binToUuid(oldRow.consumer_id);
    const itemId = binToUuid(oldRow.item_id);
    const targetProId = input.professionalId ?? binToUuid(oldRow.professional_id);

    if (oldRow.occupancy_id) {
      const occ = await trx
        .selectFrom('scheduling_occupancy')
        .select('released_at')
        .where('occupancy_id', '=', oldRow.occupancy_id)
        .executeTakeFirst();
      if (occ && occ.released_at === null) {
        await releaseOccupancy(
          {
            tenant,
            trx,
            projections: deps.projections,
            cache: deps.cache,
            now: deps.now,
          },
          {
            tenantId,
            occupancyId: binToUuid(oldRow.occupancy_id),
            reason: 'rescheduled',
            correlationId: input.correlationId,
          },
        );
      }
    }

    const newOcc = await createOccupancy(
      {
        tenant,
        trx,
        projections: deps.projections,
        ports: deps.ports,
        getRedis: deps.getRedis,
        cache: deps.cache,
        now: deps.now,
      },
      {
        tenantId,
        branch_id: branchId,
        item_kind: oldRow.item_kind,
        item_id: itemId,
        professional_id: targetProId,
        subject_id: oldRow.subject_id ? binToUuid(oldRow.subject_id) : null,
        start: startAt.toISOString(),
        origin: input.actorType === 'consumer' ? (oldRow.channel as 'consumer_web' | 'consumer_app') : 'staff_panel',
        consumer_id: consumerId,
        kind: 'definitive',
        appointment_id: newApptId,
        override: input.actorType === 'staff' ? input.override : undefined,
        caller: input.caller,
        correlationId: input.correlationId,
      },
    );

    const oldSteps = await trx
      .selectFrom('scheduling_appointment_step')
      .selectAll()
      .where('appointment_id', '=', oldBin)
      .orderBy('step_index', 'asc')
      .execute();

    await trx
      .insertInto('scheduling_appointment')
      .values({
        appointment_id: newBin,
        business_id: oldRow.business_id,
        branch_id: oldRow.branch_id,
        consumer_id: oldRow.consumer_id,
        subject_id: oldRow.subject_id,
        professional_id: uuidToBin(newOcc.professional_id),
        item_kind: oldRow.item_kind,
        item_id: oldRow.item_id,
        start_at: new Date(newOcc.shown_start),
        end_at: new Date(newOcc.shown_end),
        timezone: oldRow.timezone,
        state: 'CONFIRMADO',
        origin_ref: oldRow.origin_ref,
        origin: oldRow.origin,
        channel: oldRow.channel,
        consumer_chose_professional: Boolean(input.professionalId ?? Number(oldRow.consumer_chose_professional)),
        note: oldRow.note,
        occupancy_id: uuidToBin(newOcc.occupancy_id),
        rescheduled_from_id: oldRow.appointment_id,
        price_snapshot_cents: oldRow.price_snapshot_cents,
        currency: oldRow.currency,
        gift_card_applied_cents: oldRow.gift_card_applied_cents,
        gift_card_id: oldRow.gift_card_id,
        campaign_discount_cents: oldRow.campaign_discount_cents,
        campaign_id: oldRow.campaign_id,
        loyalty_discount_cents: oldRow.loyalty_discount_cents,
        idle_discount_cents: oldRow.idle_discount_cents,
        loyalty_redemption_id: oldRow.loyalty_redemption_id,
        final_amount_cents: oldRow.final_amount_cents,
        frozen: typeof oldRow.frozen === 'string' ? oldRow.frozen : JSON.stringify(parseFrozen(oldRow.frozen)),
        checked_in_at: null,
        checked_out_at: null,
        recorded_offline: false,
        created_by: uuidToBin(input.actorId),
        created_at: now,
        updated_at: now,
      })
      .execute();

    const steps = newOcc.steps?.length
      ? newOcc.steps
      : [{ step_index: 1, occupancy_id: newOcc.occupancy_id, shown_start: newOcc.shown_start, shown_end: newOcc.shown_end }];

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      const prev = oldSteps[i];
      await trx
        .insertInto('scheduling_appointment_step')
        .values({
          appointment_id: newBin,
          step_index: s.step_index,
          service_id: prev?.service_id ?? oldRow.item_id,
          service_version_id: prev?.service_version_id ?? oldRow.item_id,
          start_at: new Date(s.shown_start),
          end_at: new Date(s.shown_end),
          occupancy_id: uuidToBin(s.occupancy_id),
          checked_in_at: null,
          checked_out_at: null,
        })
        .execute();
    }

    await trx
      .insertInto('scheduling_appointment_transition')
      .values({
        transition_id: uuidToBin(newId()),
        appointment_id: newBin,
        from_state: null,
        to_state: 'CONFIRMADO',
        actor_type: input.actorType,
        actor_id: uuidToBin(input.actorId),
        origin: oldRow.origin,
        reason: input.reason ?? 'rescheduled',
        occurred_at: now,
        correlation_id: uuidToBin(input.correlationId),
      })
      .execute();

    const { updatedRow: oldUpdated } = await transitionAppointment(trx, {
      tenantId,
      row: oldRow as AppointmentRow,
      toState: 'REAGENDADO',
      actorType: input.actorType,
      actorId: input.actorId,
      origin: oldRow.origin,
      reason: input.reason ?? null,
      occurredAt: now,
      correlationId: input.correlationId,
    });

    await trx
      .updateTable('scheduling_affected_appointment')
      .set({ resolution: 'rescheduled', resolved_at: now })
      .where('appointment_id', '=', oldBin)
      .where('resolution', 'is', null)
      .execute();

    const newRow = await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', newBin)
      .executeTakeFirstOrThrow();

    // O agendamento novo também é anunciado (contrato `appointmentConfirmed` com `rescheduled_from_id`): sem
    // isto, quem escuta os eventos só saberia do cancelamento do horário antigo (avisos e lembretes da 011).
    await enqueueSchedulingEvent(trx, 'scheduling.appointment.confirmed.v1', eventPayloadFromRow(newRow as AppointmentRow, null, 'CONFIRMADO', input.reason ?? null), {
      tenantId,
      actorType: input.actorType === 'consumer' || input.actorType === 'staff' ? 'user' : 'system',
      actorId: input.actorId,
      correlationId: input.correlationId,
    });

    if (input.caller && input.override) {
      await auditAction(trx, input.caller, {
        action: 'scheduling.override',
        target: { type: 'appointment', id: input.appointmentId },
        tenantId,
        justification: input.override.reason,
        details: { branch_id: branchId, rescheduled_to_id: newApptId, start_at: newOcc.shown_start },
      });
    }

    return { oldUpdated, newRow: newRow as AppointmentRow, consumerId, branchId };
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId, row: txResult.newRow },
  );

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: txResult.consumerId,
    tenantId,
    appointmentId: input.appointmentId,
    state: 'REAGENDADO',
  });

  await upsertConsumerAppointmentIndex(deps.projections, {
    consumer_id: txResult.consumerId,
    tenant_id: tenantId,
    appointment_id: newApptId,
    item_kind: txResult.newRow.item_kind,
    item_id: binToUuid(txResult.newRow.item_id),
    business_name: meta.businessName,
    business_slug: meta.businessSlug,
    branch_id: txResult.branchId,
    branch_name: meta.branchName,
    service_name: meta.serviceName,
    professional_id: binToUuid(txResult.newRow.professional_id),
    professional_display_name: meta.professionalDisplayName,
    start_at: new Date(txResult.newRow.start_at),
    end_at: new Date(txResult.newRow.end_at),
    timezone: txResult.newRow.timezone,
    state: 'CONFIRMADO',
    establishment_unavailable: meta.unavailable,
  });

  publishAgendaEvent({
    tenantId,
    branchId: txResult.branchId,
    appointmentId: input.appointmentId,
    state: 'REAGENDADO',
    eventType: 'scheduling.appointment.rescheduled.v1',
    occurredAt: now,
  });
  publishAgendaEvent({
    tenantId,
    branchId: txResult.branchId,
    appointmentId: newApptId,
    state: 'CONFIRMADO',
    eventType: 'scheduling.appointment.confirmed.v1',
    occurredAt: now,
  });

  return buildAppointmentView(tenant, txResult.newRow, meta, input.actorType === 'consumer' ? now : undefined);
}

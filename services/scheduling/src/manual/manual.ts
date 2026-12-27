import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { publishAgendaEvent } from '../agenda/stream.ts';
import { freezeAppointmentVersions } from '../appointments/freeze.ts';
import { eventPayloadFromRow, type AppointmentRow } from '../appointments/transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, reachesBranch, type Caller } from '../context.ts';
import type { NoteCrypto } from '../crypto.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { actorUuid, enqueueSchedulingEvent, requestUuid } from '../events.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { recordPolicyAcceptance } from '../policy/acceptance.ts';
import { getPolicyVersionById } from '../policy/versions.ts';
import { upsertConsumerAppointmentIndex } from '../projections/consumer-index.ts';
import { closeEntries } from '../waitlist/entry.ts';

export interface CreateManualDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly noteCrypto: NoteCrypto;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CreateManualInput {
  readonly tenantId: string;
  readonly caller: Caller;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  readonly professionalId?: string | null | undefined;
  readonly subjectId?: string | null | undefined;
  readonly startIso: string;
  readonly consumerId?: string | null | undefined;
  readonly newConsumer?: { readonly name: string; readonly phone: string } | null | undefined;
  readonly note?: string | null | undefined;
  readonly override?: { readonly reason: string } | undefined;
  readonly exceedFutureLimit?: boolean | undefined;
  /** Nome de quem já tem conta, para a agenda (spec 014). */
  readonly consumerName?: string | undefined;
  /** Encaixe pela fila de espera (spec 014, REQ-FIL-021): grava a origem e encerra a entrada na mesma transação. */
  readonly waitlistEntryId?: string | undefined;
  /** Marcação "informei a política" no agendamento manual (spec 010, T020). */
  readonly policyInformed?: boolean | undefined;
  readonly ip?: string | null | undefined;
  readonly device?: string | null | undefined;
  readonly correlationId: string;
}

/**
 * Agendamento manual pela equipe (recepção/gerente/proprietário; T031; REQ-AGE-040/041/042):
 * cria em `CONFIRMADO` direto (sem reserva temporária), suporta pré-cadastro sem OTP em `identity`,
 * encaixe fora do horário com motivo (`override`) e superação explícita do limite de 5 futuros.
 */
export async function createManualAppointment(
  deps: CreateManualDeps,
  input: CreateManualInput,
): Promise<AppointmentView> {
  if (!reachesBranch(input.caller, input.branchId)) {
    throw new AppError('authz.forbidden', 403);
  }

  const now = deps.now?.() ?? new Date();
  const startAt = new Date(input.startIso);
  if (Number.isNaN(startAt.getTime())) {
    throw new AppError('validation.failed', 400);
  }

  if (!input.consumerId && !input.newConsumer) {
    throw new AppError('validation.failed', 400);
  }

  let consumerId = input.consumerId ?? null;
  let consumerDisplayName = input.consumerName;
  let preRegistered = false;

  if (!consumerId && input.newConsumer) {
    if (!deps.ports.identity) {
      throw new AppError('platform.internal_error', 500);
    }
    const createdConsumer = await deps.ports.identity.preRegisterConsumer({
      name: input.newConsumer.name.trim(),
      phone: input.newConsumer.phone.trim(),
      tenantId: input.tenantId,
    });
    consumerId = createdConsumer.consumer_id;
    consumerDisplayName = input.newConsumer.name.trim();
    preRegistered = true;
  }

  if (!consumerId) {
    throw new AppError('validation.failed', 400);
  }

  const summaries = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  const business = summaries.find((b) => b.branches.some((br) => br.branch_id === input.branchId));
  if (!business) {
    throw new AppError('scheduling.branch_not_bookable', 404);
  }
  const branch = business.branches.find((b) => b.branch_id === input.branchId)!;

  const appointmentId = newId();
  const apptBin = uuidToBin(appointmentId);
  const businessBin = uuidToBin(business.business_id);
  const branchBin = uuidToBin(input.branchId);
  const consBin = uuidToBin(consumerId);
  const itemBin = uuidToBin(input.itemId);
  const sealedNote = input.note?.trim() ? deps.noteCrypto.seal(input.note.trim()) : null;

  const txResult = await deps.tenant.transaction().execute(async (trx) => {
    if (input.waitlistEntryId) {
      const closed = await closeEntries(trx, [uuidToBin(input.waitlistEntryId)], 'fulfilled', now, {
        tenantId: input.tenantId,
        actorType: 'user',
        actorId: input.caller.accountId,
        correlationId: input.correlationId,
      });
      if (closed === 0) throw new AppError('platform.not_found', 404);
    }
    await trx
      .insertInto('scheduling_consumer_future_counter')
      .values({ business_id: businessBin, consumer_id: consBin, future_count: 0 })
      .ignore()
      .execute();

    const cntRow = await trx
      .selectFrom('scheduling_consumer_future_counter')
      .select('future_count')
      .where('business_id', '=', businessBin)
      .where('consumer_id', '=', consBin)
      .forUpdate()
      .executeTakeFirst();

    const currentFuture = Number(cntRow?.future_count ?? 0);
    if (currentFuture >= 5 && !input.exceedFutureLimit) {
      throw new AppError('scheduling.future_limit_reached', 409);
    }

    const occ = await createOccupancy(
      {
        tenant: deps.tenant,
        trx,
        projections: deps.projections,
        ports: deps.ports,
        getRedis: deps.getRedis,
        cache: deps.cache,
        now: deps.now,
      },
      {
        tenantId: input.tenantId,
        branch_id: input.branchId,
        item_kind: input.itemKind,
        item_id: input.itemId,
        professional_id: input.professionalId ?? null,
        subject_id: input.subjectId ?? null,
        start: startAt.toISOString(),
        origin: 'staff_panel',
        consumer_id: consumerId,
        kind: 'definitive',
        appointment_id: appointmentId,
        override: input.override,
        caller: input.caller,
        correlationId: input.correlationId,
      },
    );

    const frozenResult = await freezeAppointmentVersions(deps.ports, {
      tenantId: input.tenantId,
      businessId: business.business_id,
      branchId: input.branchId,
      itemKind: input.itemKind,
      itemId: input.itemId,
      professionalId: occ.professional_id,
      at: startAt,
      requirePublicVisibility: false,
    });

    await trx
      .updateTable('scheduling_consumer_future_counter')
      .set({ future_count: currentFuture + 1, updated_at: now })
      .where('business_id', '=', businessBin)
      .where('consumer_id', '=', consBin)
      .execute();

    const timezone = branch.timezone || 'America/Sao_Paulo';
    await trx
      .insertInto('scheduling_appointment')
      .values({
        appointment_id: apptBin,
        business_id: businessBin,
        branch_id: branchBin,
        consumer_id: consBin,
        subject_id: input.subjectId ? uuidToBin(input.subjectId) : null,
        professional_id: uuidToBin(occ.professional_id),
        item_kind: input.itemKind,
        item_id: itemBin,
        start_at: new Date(occ.shown_start),
        end_at: new Date(occ.shown_end),
        timezone,
        state: 'CONFIRMADO',
        origin_ref: input.waitlistEntryId ?? null,
        origin: input.waitlistEntryId ? 'waitlist' : 'manual',
        channel: 'staff_panel',
        consumer_chose_professional: Boolean(input.professionalId),
        note: sealedNote,
        occupancy_id: uuidToBin(occ.occupancy_id),
        rescheduled_from_id: null,
        price_snapshot_cents: frozenResult.priceSnapshotCents,
        currency: 'BRL',
        gift_card_applied_cents: 0n,
        gift_card_id: null,
        campaign_discount_cents: 0n,
        campaign_id: null,
        loyalty_discount_cents: 0n,
        loyalty_redemption_id: null,
        final_amount_cents: null,
        frozen: JSON.stringify(frozenResult.frozen),
        checked_in_at: null,
        checked_out_at: null,
        recorded_offline: false,
        created_by: uuidToBin(actorUuid(input.caller.accountId)),
        created_at: now,
        updated_at: now,
      })
      .execute();

    const steps = occ.steps?.length
      ? occ.steps
      : [{ step_index: 1, occupancy_id: occ.occupancy_id, shown_start: occ.shown_start, shown_end: occ.shown_end }];

    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      const sv = frozenResult.stepVersions[i];
      await trx
        .insertInto('scheduling_appointment_step')
        .values({
          appointment_id: apptBin,
          step_index: s.step_index,
          service_id: uuidToBin(sv?.service_id ?? input.itemId),
          service_version_id: uuidToBin(sv?.service_version_id ?? frozenResult.frozen.service_version_id ?? input.itemId),
          start_at: new Date(s.shown_start),
          end_at: new Date(s.shown_end),
          occupancy_id: uuidToBin(s.occupancy_id),
          checked_in_at: null,
          checked_out_at: null,
        })
        .execute();
    }

    await trx
      .insertInto('scheduling_client_link')
      .values({
        consumer_id: consBin,
        first_appointment_at: now,
        display_name_cache: (consumerDisplayName ?? 'Cliente').slice(0, 120),
        pre_registered: preRegistered,
        updated_at: now,
      })
      .onDuplicateKeyUpdate(
        consumerDisplayName ? { display_name_cache: consumerDisplayName.slice(0, 120), updated_at: now } : { updated_at: now },
      )
      .execute();

    const row = (await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .executeTakeFirstOrThrow()) as AppointmentRow;

    await trx
      .insertInto('scheduling_appointment_transition')
      .values({
        transition_id: uuidToBin(newId()),
        appointment_id: apptBin,
        from_state: null,
        to_state: 'CONFIRMADO',
        actor_type: 'staff',
        actor_id: uuidToBin(actorUuid(input.caller.accountId)),
        origin: 'manual',
        reason: input.override?.reason ?? (input.exceedFutureLimit ? 'exceed_future_limit' : null),
        occurred_at: now,
        correlation_id: uuidToBin(requestUuid(input.correlationId)),
      })
      .execute();

    if (input.policyInformed && frozenResult.frozen.policy_version_id) {
      const pv = await getPolicyVersionById(trx, frozenResult.frozen.policy_version_id);
      if (pv) {
        await recordPolicyAcceptance(trx, {
          tenantId: input.tenantId,
          appointmentId,
          policyVersionId: pv.policy_version_id,
          textSha256: pv.display_text_sha256,
          ip: input.ip ? input.ip.slice(0, 64) : null,
          device: input.device ? input.device.slice(0, 255) : null,
          channel: 'staff_informed',
          staffId: actorUuid(input.caller.accountId),
          actorId: input.caller.accountId,
          correlationId: input.correlationId,
          now,
        });
      }
    }

    await enqueueSchedulingEvent(
      trx,
      'scheduling.appointment.confirmed.v1',
      eventPayloadFromRow(row, null, 'CONFIRMADO', input.override?.reason ?? null),
      {
        tenantId: input.tenantId,
        actorType: 'user',
        actorId: input.caller.accountId,
        correlationId: input.correlationId,
      },
    );

    if (input.override) {
      await auditAction(trx, input.caller, {
        action: 'scheduling.override',
        target: { type: 'appointment', id: appointmentId },
        tenantId: input.tenantId,
        justification: input.override.reason,
        details: {
          branch_id: input.branchId,
          state: 'CONFIRMADO',
          origin: 'manual',
          exceed_future_limit: Boolean(input.exceedFutureLimit),
        },
      });
    }

    return { row, frozenResult };
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    {
      tenantId: input.tenantId,
      row: txResult.row,
      professionalNameHint: txResult.frozenResult.professionalDisplayName || undefined,
    },
  );

  await upsertConsumerAppointmentIndex(deps.projections, {
    consumer_id: consumerId,
    tenant_id: input.tenantId,
    appointment_id: appointmentId,
    item_kind: input.itemKind,
    item_id: input.itemId,
    business_name: meta.businessName,
    business_slug: meta.businessSlug,
    branch_id: input.branchId,
    branch_name: meta.branchName,
    service_name: meta.serviceName,
    professional_id: binToUuid(txResult.row.professional_id),
    professional_display_name: meta.professionalDisplayName,
    start_at: new Date(txResult.row.start_at),
    end_at: new Date(txResult.row.end_at),
    timezone: txResult.row.timezone,
    state: 'CONFIRMADO',
    establishment_unavailable: false,
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: input.branchId,
    appointmentId,
    state: 'CONFIRMADO',
    eventType: 'scheduling.appointment.confirmed.v1',
    occurredAt: now,
  });

  return buildAppointmentView(deps.tenant, txResult.row, meta);
}

import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { assertConsumerAction } from '../policy/app-actions.ts';
import { policyConsequence, resolveBusinessHealth } from '../policy/consequence.ts';
import { applyPolicyFee, publishSlotFreedLate } from '../policy/fees.ts';
import { resolveConsumerAppointmentTenant, updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { decrementFutureCounter } from './counters.ts';
import { transitionAppointment, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

export interface CancelDeps {
  readonly tenantFor: (tenantId: string) => Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

export interface CancelInput {
  readonly appointmentId: string;
  readonly actorType: 'consumer' | 'staff';
  readonly actorId: string;
  readonly tenantId?: string | undefined;
  readonly caller?: Caller | undefined;
  readonly reason?: string | null | undefined;
  readonly correlationId: string;
}

/**
 * Cancelamento transacional (`RASCUNHO` | `PENDENTE_PAGAMENTO` | `CONFIRMADO` → `CANCELADO_USUARIO` | `CANCELADO_ESTABELECIMENTO`)
 * (T020; REQ-AGE-014/034): trava a linha `FOR UPDATE`, exige motivo mínimo para a equipe, libera a ocupação e
 * decrementa o contador futuro se o estado anterior era `CONFIRMADO`. Cancelamento tardio pelo consumidor aplica
 * a multa da política congelada, também com sessão de pacote (REQ-POL-022; DF D58), e avisa a fila de espera do
 * horário liberado (REQ-POL-028). Pelo estabelecimento nunca há multa (REQ-POL-026).
 */
export async function cancelAppointment(deps: CancelDeps, input: CancelInput): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const reason = input.reason?.trim() || null;

  if (input.actorType === 'staff' && (!reason || reason.length < 3)) {
    throw new AppError('scheduling.reason_required', 422);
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
  const apptBin = uuidToBin(input.appointmentId);
  const toState = input.actorType === 'consumer' ? 'CANCELADO_USUARIO' : 'CANCELADO_ESTABELECIMENTO';

  // Negócio indisponível não atende ninguém: o bloqueio de cancelar pelo app não prende o consumidor.
  const businessUnavailable = input.actorType === 'consumer' && (await isBusinessUnavailable(deps.projections, tenantId, input));

  const result = await tenant.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .forUpdate()
      .executeTakeFirst();

    if (!row) {
      throw new AppError('scheduling.appointment_not_found', 404);
    }

    if (input.actorType === 'consumer') {
      if (binToUuid(row.consumer_id) !== input.actorId) {
        throw new AppError('authz.forbidden', 403);
      }
      if (!businessUnavailable) await assertConsumerAction(trx, row as AppointmentRow, now, 'cancel');
    } else if (input.caller && !reachesBranch(input.caller, binToUuid(row.branch_id))) {
      throw new AppError('authz.forbidden', 403);
    }

    if (row.occupancy_id) {
      const occ = await trx
        .selectFrom('scheduling_occupancy')
        .select('released_at')
        .where('occupancy_id', '=', row.occupancy_id)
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
            occupancyId: binToUuid(row.occupancy_id),
            reason: 'cancelled',
            correlationId: input.correlationId,
          },
        );
      }
    }

    const wasConfirmed = row.state === 'CONFIRMADO';
    const health =
      wasConfirmed && input.actorType === 'consumer'
        ? await resolveBusinessHealth(deps.ports.tenancy, tenantId, binToUuid(row.business_id))
        : null;
    const cancelEvaluation =
      wasConfirmed && input.actorType === 'consumer' && health
        ? await policyConsequence(trx, row as AppointmentRow, now, 'cancel', health)
        : null;
    const isFreeCancel = cancelEvaluation ? now.getTime() <= cancelEvaluation.deadline_free_at.getTime() : undefined;

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId,
      row: row as AppointmentRow,
      toState,
      actorType: input.actorType,
      actorId: input.actorId,
      origin: row.origin,
      reason,
      occurredAt: now,
      correlationId: input.correlationId,
      ...(isFreeCancel !== undefined ? { eventDataPatch: { free_cancel: isFreeCancel } } : {}),
    });

    if (wasConfirmed && input.actorType === 'consumer' && cancelEvaluation && !isFreeCancel) {
      await settleLateCancel(trx, {
        tenantId,
        row,
        actorId: input.actorId,
        correlationId: input.correlationId,
        now,
        ev: cancelEvaluation,
      });
    }

    // Ocorrência de série não conta no limite de futuros (REQ-SER-005), então não desconta.
    if (wasConfirmed && row.origin !== 'series') {
      await decrementFutureCounter(trx, {
        businessId: binToUuid(row.business_id),
        consumerId: binToUuid(row.consumer_id),
        now,
      });
    }

    await trx
      .updateTable('scheduling_affected_appointment')
      .set({ resolution: 'cancelled', resolved_at: now })
      .where('appointment_id', '=', apptBin)
      .where('resolution', 'is', null)
      .execute();

    await trx
      .updateTable('scheduling_pending_record')
      .set({ resolution: 'cancelled', resolved_by: uuidToBin(input.actorId), resolved_at: now })
      .where('appointment_id', '=', apptBin)
      .where('resolution', 'is', null)
      .execute();

    return { updatedRow, eventType };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(result.updatedRow.consumer_id),
    tenantId,
    appointmentId: input.appointmentId,
    state: toState,
  });

  publishAgendaEvent({
    tenantId,
    branchId: binToUuid(result.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: toState,
    eventType: result.eventType,
    occurredAt: now,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId, row: result.updatedRow as AppointmentRow },
  );
  return buildAppointmentView(tenant, result.updatedRow as AppointmentRow, meta);
}

/** Situação do negócio na projeção do consumidor, atualizada pelos eventos da 004/005. */
async function isBusinessUnavailable(projections: Kysely<SchedulingProjectionsDb>, tenantId: string, input: CancelInput): Promise<boolean> {
  const row = await projections
    .selectFrom('scheduling_consumer_appointments_index')
    .select('establishment_unavailable')
    .where('consumer_id', '=', uuidToBin(input.actorId))
    .where('tenant_id', '=', uuidToBin(tenantId))
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .executeTakeFirst();
  return Boolean(Number(row?.establishment_unavailable ?? 0));
}

async function settleLateCancel(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly row: AppointmentRow;
    readonly actorId: string;
    readonly correlationId: string;
    readonly now: Date;
    readonly ev: NonNullable<Awaited<ReturnType<typeof policyConsequence>>>;
  },
): Promise<void> {
  const { row, now, ev } = input;
  const base = { tenantId: input.tenantId, appointmentId: binToUuid(row.appointment_id), branchId: binToUuid(row.branch_id), actorId: input.actorId, correlationId: input.correlationId };
  const amountCents =
    ev.consequence.kind === 'health_deposit_retained' ? ev.consequence.retained_cents : ev.consequence.fee_cents;
  await applyPolicyFee(trx, {
    ...base,
    businessId: binToUuid(row.business_id),
    consumerId: binToUuid(row.consumer_id),
    kind: 'late_cancel',
    amountCents,
    form: ev.consequence.form,
  });
  if (new Date(row.start_at).getTime() > now.getTime()) {
    await publishSlotFreedLate(trx, { ...base, professionalId: binToUuid(row.professional_id), startAt: new Date(row.start_at), endAt: new Date(row.end_at) });
  }
}

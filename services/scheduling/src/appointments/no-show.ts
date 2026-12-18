import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { publishAgendaEvent } from '../agenda/stream.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { decrementFutureCounter } from './counters.ts';
import { transitionAppointment, type AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from './view.ts';

const DEFAULT_NO_SHOW_TOLERANCE_MIN = 10;

export interface NoShowDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

/**
 * Marcação de não comparecimento (`CONFIRMADO` → `NO_SHOW`) (T049; REQ-AGE-060):
 * só permite após a tolerância configurada; libera eventual ocupação futura e atualiza pendências.
 */
export async function markAppointmentNoShow(
  deps: NoShowDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly appointmentId: string;
    readonly reason?: string | null | undefined;
    readonly correlationId: string;
  },
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const apptBin = uuidToBin(input.appointmentId);

  const preRow = await deps.tenant
    .selectFrom('scheduling_appointment')
    .select(['business_id', 'branch_id', 'item_kind', 'item_id', 'start_at'])
    .where('appointment_id', '=', apptBin)
    .executeTakeFirst();
  if (!preRow) throw new AppError('scheduling.appointment_not_found', 404);

  const policy = deps.ports.policy?.getActivePolicyVersion
    ? await deps.ports.policy
        .getActivePolicyVersion({
          tenantId: input.tenantId,
          businessId: binToUuid(preRow.business_id),
          branchId: binToUuid(preRow.branch_id),
          itemKind: preRow.item_kind,
          itemId: binToUuid(preRow.item_id),
          at: new Date(preRow.start_at),
        })
        .catch(() => null)
    : null;
  const toleranceMin = policy?.no_show_tolerance_min ?? DEFAULT_NO_SHOW_TOLERANCE_MIN;
  const thresholdMs = new Date(preRow.start_at).getTime() + toleranceMin * 60_000;
  if (now.getTime() < thresholdMs) {
    throw new AppError('scheduling.no_show_too_early', 409);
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

    if (row.occupancy_id) {
      const occ = await trx
        .selectFrom('scheduling_occupancy')
        .select('released_at')
        .where('occupancy_id', '=', row.occupancy_id)
        .executeTakeFirst();
      if (occ && occ.released_at === null) {
        await releaseOccupancy(
          { tenant: deps.tenant, trx, projections: deps.projections, cache: deps.cache, now: deps.now },
          {
            tenantId: input.tenantId,
            occupancyId: binToUuid(row.occupancy_id),
            reason: 'no_show_released',
            correlationId: input.correlationId,
          },
        );
      }
    }

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId: input.tenantId,
      row,
      toState: 'NO_SHOW',
      actorType: 'staff',
      actorId: input.caller.accountId,
      origin: input.caller.roles.includes('professional') ? 'pro_app' : 'staff_panel',
      reason: input.reason ?? 'no_show',
      occurredAt: now,
      correlationId: input.correlationId,
    });

    // Ocorrência de série não conta no limite de futuros (REQ-SER-005), então não desconta.
    if (row.origin !== 'series') {
      await decrementFutureCounter(trx, {
        businessId: binToUuid(row.business_id),
        consumerId: binToUuid(row.consumer_id),
        now,
      });
    }

    await trx
      .updateTable('scheduling_pending_record')
      .set({ resolution: 'no_show', resolved_by: uuidToBin(input.caller.accountId), resolved_at: now })
      .where('appointment_id', '=', apptBin)
      .where('resolution', 'is', null)
      .execute();

    return { updatedRow, eventType };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(txResult.updatedRow.consumer_id),
    tenantId: input.tenantId,
    appointmentId: input.appointmentId,
    state: 'NO_SHOW',
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: binToUuid(txResult.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: 'NO_SHOW',
    eventType: txResult.eventType,
    occurredAt: now,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId: input.tenantId, row: txResult.updatedRow },
  );
  return buildAppointmentView(deps.tenant, txResult.updatedRow, meta);
}

/**
 * Correção de `NO_SHOW` dentro de 48 h (`NO_SHOW` → `CONFIRMADO` | `CONCLUIDO`)
 * (T049; REQ-AGE-062): exige motivo e registra trilha no histórico.
 */
export async function correctAppointmentNoShow(
  deps: NoShowDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly appointmentId: string;
    readonly targetState: 'CONFIRMADO' | 'CONCLUIDO';
    readonly reason: string;
    readonly correlationId: string;
  },
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new AppError('scheduling.reason_required', 422);
  }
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

    const noShowTransition = await trx
      .selectFrom('scheduling_appointment_transition')
      .select('occurred_at')
      .where('appointment_id', '=', apptBin)
      .where('to_state', '=', 'NO_SHOW')
      .orderBy('occurred_at', 'desc')
      .executeTakeFirst();

    const elapsedSinceNoShowMs = noShowTransition
      ? now.getTime() - new Date(noShowTransition.occurred_at).getTime()
      : undefined;

    const { updatedRow, eventType } = await transitionAppointment(trx, {
      tenantId: input.tenantId,
      row,
      toState: input.targetState,
      actorType: 'staff',
      actorId: input.caller.accountId,
      origin: 'staff_panel',
      reason,
      elapsedSinceNoShowMs,
      occurredAt: now,
      correlationId: input.correlationId,
      extraPatch:
        input.targetState === 'CONCLUIDO'
          ? { checked_out_at: now, final_amount_cents: row.final_amount_cents ?? row.price_snapshot_cents }
          : undefined,
    });

    return { updatedRow, eventType };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(txResult.updatedRow.consumer_id),
    tenantId: input.tenantId,
    appointmentId: input.appointmentId,
    state: input.targetState,
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: binToUuid(txResult.updatedRow.branch_id),
    appointmentId: input.appointmentId,
    state: input.targetState,
    eventType: txResult.eventType,
    occurredAt: now,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    { tenantId: input.tenantId, row: txResult.updatedRow },
  );
  return buildAppointmentView(deps.tenant, txResult.updatedRow, meta);
}

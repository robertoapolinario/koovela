import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { recordProfessionalChanged, type AppointmentRow } from '../appointments/transition.ts';
import { buildAppointmentView, resolveDisplayMeta, type AppointmentView } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, reachesBranch, type Caller } from '../context.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { updateConsumerAppointmentState } from '../projections/consumer-index.ts';
import { publishAgendaEvent } from './stream.ts';

export interface ChangeProfessionalDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly now?: (() => Date) | undefined;
}

/**
 * Troca de profissional de um agendamento `CONFIRMADO` (T039; REQ-AGE-034):
 * verifica elegibilidade, troca a ocupação no mesmo horário de forma atômica, audita `scheduling.appointment.reassign`
 * e publica evento para aviso ao consumidor e atualização do índice global.
 */
export async function changeAppointmentProfessional(
  deps: ChangeProfessionalDeps,
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly appointmentId: string;
    readonly professionalId: string;
    readonly reason?: string | null | undefined;
    readonly correlationId: string;
  },
): Promise<AppointmentView> {
  const now = deps.now?.() ?? new Date();
  const apptBin = uuidToBin(input.appointmentId);
  const reason = input.reason?.trim() || 'troca_profissional';

  const txResult = await deps.tenant.transaction().execute(async (trx) => {
    const row = (await trx
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', apptBin)
      .forUpdate()
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    const branchId = binToUuid(row.branch_id);
    if (!reachesBranch(input.caller, branchId)) throw new AppError('authz.forbidden', 403);
    if (row.state !== 'CONFIRMADO') throw new AppError('scheduling.invalid_transition', 409);

    const eligible = await deps.ports.workforce.listEligibleProfessionals({
      tenantId: input.tenantId,
      branchId,
      itemKind: row.item_kind,
      itemId: binToUuid(row.item_id),
    });
    const targetPro = eligible.find((p) => p.professional_id === input.professionalId);
    if (!targetPro) {
      throw new AppError('scheduling.professional_ineligible', 422);
    }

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
            reason: 'reassigned',
            correlationId: input.correlationId,
          },
        );
      }
    }

    const newOcc = await createOccupancy(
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
        branch_id: branchId,
        item_kind: row.item_kind,
        item_id: binToUuid(row.item_id),
        professional_id: input.professionalId,
        subject_id: row.subject_id ? binToUuid(row.subject_id) : null,
        start: new Date(row.start_at).toISOString(),
        origin: 'staff_panel',
        consumer_id: binToUuid(row.consumer_id),
        kind: 'definitive',
        appointment_id: input.appointmentId,
        caller: input.caller,
        correlationId: input.correlationId,
      },
    );

    await trx
      .updateTable('scheduling_appointment')
      .set({ occupancy_id: uuidToBin(newOcc.occupancy_id) })
      .where('appointment_id', '=', apptBin)
      .execute();

    const { updatedRow } = await recordProfessionalChanged(trx, {
      tenantId: input.tenantId,
      row,
      newProfessionalId: input.professionalId,
      actorId: input.caller.accountId,
      origin: 'staff_panel',
      reason,
      occurredAt: now,
      correlationId: input.correlationId,
    });

    await trx
      .updateTable('scheduling_affected_appointment')
      .set({ resolution: 'professional_changed', resolved_at: now })
      .where('appointment_id', '=', apptBin)
      .where('resolution', 'is', null)
      .execute();

    await auditAction(trx, input.caller, {
      action: 'scheduling.appointment.reassign',
      target: { type: 'appointment', id: input.appointmentId },
      tenantId: input.tenantId,
      justification: reason,
      details: { branch_id: branchId, previous_professional_id: binToUuid(row.professional_id), professional_id: input.professionalId },
    });

    return { updatedRow, targetProName: targetPro.display_name, branchId };
  });

  await updateConsumerAppointmentState(deps.projections, {
    consumerId: binToUuid(txResult.updatedRow.consumer_id),
    tenantId: input.tenantId,
    appointmentId: input.appointmentId,
    state: txResult.updatedRow.state,
    professionalId: input.professionalId,
    professionalDisplayName: txResult.targetProName,
  });

  publishAgendaEvent({
    tenantId: input.tenantId,
    branchId: txResult.branchId,
    appointmentId: input.appointmentId,
    state: txResult.updatedRow.state,
    eventType: 'scheduling.appointment.professional_changed.v1',
    occurredAt: now,
  });

  const meta = await resolveDisplayMeta(
    { ports: deps.ports, projections: deps.projections },
    {
      tenantId: input.tenantId,
      row: txResult.updatedRow,
      professionalNameHint: txResult.targetProName,
    },
  );
  return buildAppointmentView(deps.tenant, txResult.updatedRow, meta);
}

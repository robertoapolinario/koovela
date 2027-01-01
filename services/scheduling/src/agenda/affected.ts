import type { Redis } from 'ioredis';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { cancelAppointment } from '../appointments/cancel.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { auditAction, reachesBranch, type Caller } from '../context.ts';
import { TENANCY_EXCHANGE, WORKFORCE_EXCHANGE } from '../domain.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { seriesMarksFor } from '../series/on-affected.ts';
import { changeAppointmentProfessional } from './commands.ts';

export interface AffectedItemView {
  readonly appointment_id: string;
  readonly cause: string;
  readonly detected_at: string;
  readonly resolution: string | null;
  readonly start_at: string;
  readonly professional_id: string;
  /** Ocorrência de série (spec 013, T020): só presente quando o agendamento é de uma série. */
  readonly series_id?: string;
  readonly sequence?: number;
}

export const affectedWorkforceTopology: Topology = {
  exchange: WORKFORCE_EXCHANGE,
  queue: 'scheduling.affected.workforce',
  bindings: [
    'workforce.availability.changed.v1',
    'workforce.engagement.ended.v1',
    'workforce.time_off.decided.v1',
  ],
  dlq: 'scheduling.affected.workforce.dlq',
};

export const affectedTenancyTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'scheduling.affected.tenancy',
  bindings: ['tenancy.branch.hours_changed.v1'],
  dlq: 'scheduling.affected.tenancy.dlq',
};

/**
 * Consumidores de eventos que colocam agendamentos futuros na fila de afetados (T040; REQ-AGE-035):
 * alteração de disponibilidade/folga/desligamento (007) e mudança de horário da filial (005).
 */
export function affectedWorkforceConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: affectedWorkforceTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = (env.data ?? {}) as Record<string, unknown>;
      const proId = typeof d.professional_id === 'string' ? d.professional_id : undefined;
      if (!proId) return 'ignored';

      const tenant = spaces().tenant(env.tenant_id);
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.affected.workforce', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      // A equipe já conferiu (quem só ganha horário numa troca, ou fim de vínculo agendado): nada a resolver.
      if (d.affects_appointments === false) return 'ignored';

      const now = env.occurred_at ? new Date(env.occurred_at) : new Date();
      let cause: 'schedule' | 'time_off' | 'swap' = 'schedule';
      let query = tenant
        .selectFrom('scheduling_appointment')
        .select(['appointment_id'])
        .where('professional_id', '=', uuidToBin(proId))
        .where('state', '=', 'CONFIRMADO')
        .where('start_at', '>', now);

      if (env.event_type === 'workforce.time_off.decided.v1') {
        if (d.decision && d.decision !== 'approved') return 'ignored';
        cause = 'time_off';
        const startsAt = typeof d.starts_at === 'string' ? new Date(d.starts_at) : null;
        const endsAt = typeof d.ends_at === 'string' ? new Date(d.ends_at) : null;
        if (startsAt && endsAt) {
          query = query.where('start_at', '<', endsAt).where('end_at', '>', startsAt);
        }
      }

      if (env.event_type === 'workforce.availability.changed.v1') {
        // A mudança vale a partir de `from`; numa troca de turno, só naquele dia.
        if (typeof d.from === 'string') query = query.where('end_at', '>', new Date(d.from));
        if (d.cause === 'swap' && typeof d.to === 'string') {
          cause = 'swap';
          query = query.where('start_at', '<', new Date(d.to));
        }
      }

      const rows = await query.execute();
      for (const r of rows) {
        await tenant
          .insertInto('scheduling_affected_appointment')
          .values({
            appointment_id: r.appointment_id,
            cause,
            detected_at: now,
            resolution: null,
            resolved_at: null,
          })
          .ignore()
          .execute();
      }
      return 'applied';
    },
  };
}

export function affectedTenancyConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: affectedTenancyTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = (env.data ?? {}) as Record<string, unknown>;
      const branchId = typeof d.branch_id === 'string' ? d.branch_id : undefined;
      if (!branchId) return 'ignored';

      const tenant = spaces().tenant(env.tenant_id);
      const inserted = await tenant
        .insertInto('scheduling_inbox')
        .values({ consumer: 'scheduling.affected.tenancy', event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';

      const now = env.occurred_at ? new Date(env.occurred_at) : new Date();
      const rows = await tenant
        .selectFrom('scheduling_appointment')
        .select(['appointment_id'])
        .where('branch_id', '=', uuidToBin(branchId))
        .where('state', '=', 'CONFIRMADO')
        .where('start_at', '>', now)
        .execute();

      for (const r of rows) {
        await tenant
          .insertInto('scheduling_affected_appointment')
          .values({
            appointment_id: r.appointment_id,
            cause: 'branch_hours',
            detected_at: now,
            resolution: null,
            resolved_at: null,
          })
          .ignore()
          .execute();
      }
      return 'applied';
    },
  };
}

export async function listAffectedAppointments(
  tenant: Kysely<SchedulingTenantDb>,
  input: { readonly caller: Caller; readonly branchId?: string | undefined },
): Promise<AffectedItemView[]> {
  if (input.branchId && !reachesBranch(input.caller, input.branchId)) {
    throw new AppError('authz.forbidden', 403);
  }

  let q = tenant
    .selectFrom('scheduling_affected_appointment as aff')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'aff.appointment_id')
    .select([
      'aff.appointment_id',
      'aff.cause',
      'aff.detected_at',
      'aff.resolution',
      'a.branch_id',
      'a.start_at',
      'a.professional_id',
    ])
    .where('aff.resolution', 'is', null)
    .orderBy('a.start_at', 'asc');

  if (input.branchId) {
    q = q.where('a.branch_id', '=', uuidToBin(input.branchId));
  }

  const rows = (await q.execute()).filter((r) => reachesBranch(input.caller, binToUuid(r.branch_id)));
  const marks = await seriesMarksFor(tenant, rows.map((r) => r.appointment_id));
  return rows.map((r) => {
    const appointmentId = binToUuid(r.appointment_id);
    const mark = marks.get(appointmentId);
    return {
      appointment_id: appointmentId,
      cause: r.cause,
      detected_at: new Date(r.detected_at).toISOString(),
      resolution: r.resolution,
      start_at: new Date(r.start_at).toISOString(),
      professional_id: binToUuid(r.professional_id),
      ...(mark ? { series_id: mark.series_id, sequence: mark.sequence } : {}),
    };
  });
}

export async function resolveAffectedAppointments(
  deps: {
    readonly tenantFor: (tenantId: string) => Kysely<SchedulingTenantDb>;
    readonly projections: Kysely<SchedulingProjectionsDb>;
    readonly ports: SchedulingPorts;
    readonly getRedis: () => Promise<Redis | null>;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly caller: Caller;
    readonly correlationId: string;
    readonly items: readonly {
      readonly appointment_id: string;
      readonly action: 'reschedule' | 'change_professional' | 'cancel' | 'keep';
      readonly start?: string | undefined;
      readonly professional_id?: string | undefined;
      readonly reason?: string | undefined;
    }[];
  },
): Promise<{
  readonly resolved: string[];
  readonly failed: { readonly appointment_id: string; readonly code: string }[];
}> {
  const tenant = deps.tenantFor(input.tenantId);
  const now = deps.now?.() ?? new Date();
  const resolved: string[] = [];
  const failed: { appointment_id: string; code: string }[] = [];

  for (const item of input.items) {
    try {
      if (item.action === 'reschedule') {
        if (!item.start) throw new AppError('validation.failed', 422);
        await rescheduleAppointment(
          {
            tenantFor: deps.tenantFor,
            projections: deps.projections,
            ports: deps.ports,
            getRedis: deps.getRedis,
            cache: deps.cache,
            now: deps.now,
          },
          {
            appointmentId: item.appointment_id,
            actorType: 'staff',
            actorId: input.caller.accountId,
            tenantId: input.tenantId,
            caller: input.caller,
            startIso: item.start,
            professionalId: item.professional_id,
            reason: item.reason ?? 'affected_resolution',
            correlationId: input.correlationId,
          },
        );
      } else if (item.action === 'change_professional') {
        if (!item.professional_id) throw new AppError('validation.failed', 422);
        await changeAppointmentProfessional(
          {
            tenant,
            projections: deps.projections,
            ports: deps.ports,
            getRedis: deps.getRedis,
            cache: deps.cache,
            now: deps.now,
          },
          {
            tenantId: input.tenantId,
            caller: input.caller,
            appointmentId: item.appointment_id,
            professionalId: item.professional_id,
            reason: item.reason ?? 'affected_resolution',
            correlationId: input.correlationId,
          },
        );
      } else if (item.action === 'cancel') {
        await cancelAppointment(
          {
            tenantFor: deps.tenantFor,
            projections: deps.projections,
            ports: deps.ports,
            cache: deps.cache,
            now: deps.now,
          },
          {
            appointmentId: item.appointment_id,
            actorType: 'staff',
            actorId: input.caller.accountId,
            tenantId: input.tenantId,
            caller: input.caller,
            reason: item.reason ?? 'affected_cancelled',
            correlationId: input.correlationId,
          },
        );
      } else {
        const row = await tenant
          .selectFrom('scheduling_appointment')
          .select('branch_id')
          .where('appointment_id', '=', uuidToBin(item.appointment_id))
          .executeTakeFirst();
        if (!row) throw new AppError('scheduling.appointment_not_found', 404);
        if (!reachesBranch(input.caller, binToUuid(row.branch_id))) throw new AppError('authz.forbidden', 403);
        await tenant.transaction().execute(async (trx) => {
          await trx
            .updateTable('scheduling_affected_appointment')
            .set({ resolution: 'kept', resolved_at: now })
            .where('appointment_id', '=', uuidToBin(item.appointment_id))
            .execute();
          await auditAction(trx, input.caller, {
            action: 'scheduling.appointment.reassign',
            target: { type: 'appointment', id: item.appointment_id },
            tenantId: input.tenantId,
            justification: item.reason ?? null,
            details: { branch_id: binToUuid(row.branch_id), affected_resolution: 'kept' },
          });
        });
      }
      resolved.push(item.appointment_id);
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'platform.internal_error';
      failed.push({ appointment_id: item.appointment_id, code });
    }
  }

  return { resolved, failed };
}

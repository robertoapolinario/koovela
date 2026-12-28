import { randomUUID } from 'node:crypto';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { publishPolicyEvent } from './outbox.ts';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { DOMAIN } from '../domain.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { listTenantIdsFromSchemata } from '../events.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { decrementNoShowCounter } from './counter.ts';
import { revertPolicyFee } from './fees.ts';

export async function openDispute(
  db: Kysely<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly consumerId: string;
    readonly kind: 'fee' | 'not_served';
    readonly text: string;
    readonly correlationId: string;
    readonly now?: Date | undefined;
  },
): Promise<{ readonly dispute_id: string; readonly state: 'open'; readonly due_at: Date }> {
  if (!input.text || input.text.trim().length === 0 || input.text.length > 500) {
    throw new AppError('scheduling.policy_dispute_text_invalid', 422);
  }
  const now = input.now ?? new Date();
  return db.transaction().execute(async (trx) => {
    const appt = await trx
      .selectFrom('scheduling_appointment')
      .select(['appointment_id', 'business_id', 'branch_id', 'consumer_id', 'start_at'])
      .where('appointment_id', '=', uuidToBin(input.appointmentId))
      .executeTakeFirst();
    if (!appt || binToUuid(appt.consumer_id) !== input.consumerId) {
      throw new AppError('platform.not_found', 404);
    }

    let feeId: string | null = null;
    if (input.kind === 'not_served') {
      const deadline = new Date(new Date(appt.start_at).getTime() + 48 * 3600_000);
      if (now.getTime() > deadline.getTime()) {
        throw new AppError('policy.dispute_window_closed', 409);
      }
    } else {
      const fee = await trx
        .selectFrom('scheduling_policy_fee')
        .select(['fee_id', 'state', 'created_at'])
        .where('appointment_id', '=', appt.appointment_id)
        .orderBy('created_at', 'desc')
        .limit(1)
        .forUpdate()
        .executeTakeFirst();
      if (!fee) throw new AppError('platform.not_found', 404);
      const deadline = new Date(new Date(fee.created_at).getTime() + 7 * 86400_000);
      if (now.getTime() > deadline.getTime()) {
        throw new AppError('policy.dispute_window_closed', 409);
      }
      feeId = binToUuid(fee.fee_id);
      if (fee.state === 'applied') {
        await trx
          .updateTable('scheduling_policy_fee')
          .set({ state: 'suspended' })
          .where('fee_id', '=', fee.fee_id)
          .execute();
      }
    }

    const disputeId = randomUUID();
    const dueAt = new Date(now.getTime() + 7 * 86400_000);
    await trx
      .insertInto('scheduling_policy_dispute')
      .values({
        dispute_id: uuidToBin(disputeId),
        fee_id: feeId ? uuidToBin(feeId) : null,
        appointment_id: appt.appointment_id,
        business_id: appt.business_id,
        branch_id: appt.branch_id,
        consumer_id: appt.consumer_id,
        kind: input.kind,
        text: input.text,
        opened_at: now,
        due_at: dueAt,
        state: 'open',
        response: null,
        decided_by: null,
        decided_at: null,
      })
      .execute();

    await publishPolicyEvent(trx, {
      eventType: 'scheduling.policy_dispute.changed.v1',
      tenantId: input.tenantId,
      actor: { id: input.consumerId, type: 'consumer' },
      correlationId: input.correlationId,
      data: {
        dispute_id: disputeId,
        fee_id: feeId,
        appointment_id: input.appointmentId,
        kind: input.kind,
        state: 'open',
      },
    });

    return { dispute_id: disputeId, state: 'open', due_at: dueAt };
  });
}

export async function decideDispute(
  db: Kysely<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly disputeId: string;
    readonly decision: 'accept' | 'reject';
    readonly response: string;
    readonly actor: {
      readonly id: string;
      readonly profile: 'receptionist' | 'manager' | 'owner';
      readonly ip: string;
      readonly requestId: string;
      readonly correlationId: string;
    };
  },
): Promise<{ readonly dispute_id: string; readonly state: 'accepted' | 'rejected' }> {
  const now = new Date();
  const nextState = input.decision === 'accept' ? 'accepted' : 'rejected';
  return db.transaction().execute(async (trx) => {
    const d = await trx
      .selectFrom('scheduling_policy_dispute')
      .selectAll()
      .where('dispute_id', '=', uuidToBin(input.disputeId))
      .forUpdate()
      .executeTakeFirst();
    if (!d) throw new AppError('platform.not_found', 404);
    if (d.state !== 'open') throw new AppError('scheduling.policy_dispute_already_decided', 409);

    await trx
      .updateTable('scheduling_policy_dispute')
      .set({
        state: nextState,
        response: input.response,
        decided_by: uuidToBin(input.actor.id),
        decided_at: now,
      })
      .where('dispute_id', '=', d.dispute_id)
      .execute();

    const apptId = binToUuid(d.appointment_id);
    if (nextState === 'accepted') {
      await revertPolicyFee(trx, {
        tenantId: input.tenantId,
        appointmentId: apptId,
        reason: input.response || 'Contestação aceita',
        actorId: input.actor.id,
        correlationId: input.actor.correlationId,
      });
      await decrementNoShowCounter(trx, binToUuid(d.business_id), binToUuid(d.consumer_id), now);
    } else if (d.fee_id) {
      await trx
        .updateTable('scheduling_policy_fee')
        .set({ state: 'applied' })
        .where('fee_id', '=', d.fee_id)
        .where('state', '=', 'suspended')
        .execute();
    }

    await record(trx as never, DOMAIN, {
      category: 'tenant_admin',
      action: 'policy.dispute.decide',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'scheduling_policy_dispute', id: input.disputeId },
      justification: input.response,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
      details: { decision: input.decision, appointment_id: apptId },
    });

    await publishPolicyEvent(trx, {
      eventType: 'scheduling.policy_dispute.changed.v1',
      tenantId: input.tenantId,
      actor: { id: input.actor.id, type: input.actor.profile },
      correlationId: input.actor.correlationId,
      data: {
        dispute_id: input.disputeId,
        fee_id: d.fee_id ? binToUuid(d.fee_id) : null,
        appointment_id: apptId,
        kind: d.kind,
        state: nextState,
      },
    });

    return { dispute_id: input.disputeId, state: nextState };
  });
}

export async function listDisputes(
  db: Kysely<SchedulingTenantDb>,
  filter: { readonly branchId?: string | undefined; readonly state?: string | undefined },
) {
  let q = db.selectFrom('scheduling_policy_dispute').selectAll().orderBy('opened_at', 'desc');
  if (filter.branchId) q = q.where('branch_id', '=', uuidToBin(filter.branchId));
  if (filter.state) q = q.where('state', '=', filter.state as 'open' | 'accepted' | 'rejected' | 'auto_accepted');
  const rows = await q.execute();
  return rows.map((r) => ({
    dispute_id: binToUuid(r.dispute_id),
    fee_id: r.fee_id ? binToUuid(r.fee_id) : null,
    appointment_id: binToUuid(r.appointment_id),
    branch_id: binToUuid(r.branch_id),
    kind: r.kind,
    text: r.text,
    opened_at: new Date(r.opened_at).toISOString(),
    due_at: new Date(r.due_at).toISOString(),
    state: r.state,
    response: r.response,
  }));
}

export async function autoAcceptExpiredDisputes(
  db: Kysely<SchedulingTenantDb>,
  tenantId: string,
  now = new Date(),
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const expired = await trx
      .selectFrom('scheduling_policy_dispute')
      .selectAll()
      .where('state', '=', 'open')
      .where('due_at', '<=', now)
      .forUpdate()
      .execute();

    for (const d of expired) {
      await trx
        .updateTable('scheduling_policy_dispute')
        .set({ state: 'auto_accepted', decided_at: now, response: 'Aceite automático por prazo (7 dias)' })
        .where('dispute_id', '=', d.dispute_id)
        .execute();

      const apptId = binToUuid(d.appointment_id);
      await revertPolicyFee(trx, {
        tenantId,
        appointmentId: apptId,
        reason: 'Aceite automático por prazo (7 dias)',
        actorId: binToUuid(d.business_id),
        correlationId: binToUuid(d.dispute_id),
      });
      await decrementNoShowCounter(trx, binToUuid(d.business_id), binToUuid(d.consumer_id), now);
    }
    return expired.length;
  });
}

/**
 * Tarefa agendada que aceita automaticamente contestações vencidas há 7 dias em todos os tenants
 * (spec 010, T033; REQ-POL-032). Idempotente: só seleciona `state = 'open'` com `due_at <= now`.
 */
export function autoAcceptExpiredDisputesJob(spaces: () => SchedulingSpaces) {
  return {
    name: 'auto-accept-expired-disputes',
    everyMs: 3_600_000,
    run: async (db: unknown) => {
      const tenantIds = await listTenantIdsFromSchemata(200, 0, db as never);
      let total = 0;
      for (const tid of tenantIds) {
        total += await autoAcceptExpiredDisputes(spaces().tenant(tid), tid).catch((e: { code?: string }) => {
          if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
          throw e;
        });
      }
      return total;
    },
  };
}

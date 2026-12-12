import { randomUUID } from 'node:crypto';
import type { FeeForm } from '@koovela/domain-policy';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { publishPolicyEvent } from './outbox.ts';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import { DOMAIN } from '../domain.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { hasPolicyAcceptance } from './acceptance.ts';
import { decrementNoShowCounter } from './counter.ts';

export async function applyPolicyFee(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly businessId: string;
    readonly branchId: string;
    readonly consumerId: string;
    readonly kind: 'late_cancel' | 'no_show';
    readonly amountCents: bigint;
    readonly form: FeeForm;
    readonly hasSavedCard?: boolean | undefined;
    readonly actorId: string;
    readonly correlationId: string;
  },
): Promise<{ readonly fee_id: string; readonly form: FeeForm } | null> {
  if (input.amountCents <= 0n) return null;

  const accepted = await hasPolicyAcceptance(trx, input.appointmentId);
  let effectiveForm: FeeForm = accepted ? input.form : 'record_only';
  if (effectiveForm === 'retain_deposit_and_charge_card' && input.hasSavedCard === false) {
    effectiveForm = 'record_only';
  }

  const feeId = randomUUID();
  await trx
    .insertInto('scheduling_policy_fee')
    .values({
      fee_id: uuidToBin(feeId),
      appointment_id: uuidToBin(input.appointmentId),
      business_id: uuidToBin(input.businessId),
      branch_id: uuidToBin(input.branchId),
      consumer_id: uuidToBin(input.consumerId),
      kind: input.kind,
      amount_cents: input.amountCents,
      currency: 'BRL',
      form: effectiveForm,
      state: 'applied',
      reason: null,
      decided_by: null,
      decided_at: null,
    })
    .execute();

  await publishPolicyEvent(trx, {
    eventType: 'scheduling.policy_fee.changed.v1',
    tenantId: input.tenantId,
    actor: { id: input.actorId, type: 'system' },
    correlationId: input.correlationId,
    data: {
      fee_id: feeId,
      appointment_id: input.appointmentId,
      kind: input.kind,
      state: 'applied',
      amount: { amount_cents: Number(input.amountCents), currency: 'BRL' },
      form: effectiveForm,
    },
  });

  return { fee_id: feeId, form: effectiveForm };
}

export async function publishSlotFreedLate(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly branchId: string;
    readonly professionalId: string;
    readonly startAt: Date;
    readonly endAt: Date;
    readonly actorId: string;
    readonly correlationId: string;
  },
): Promise<void> {
  await publishPolicyEvent(trx, {
    eventType: 'scheduling.policy.slot_freed_late.v1',
    tenantId: input.tenantId,
    actor: { id: input.actorId, type: 'consumer' },
    correlationId: input.correlationId,
    data: {
      appointment_id: input.appointmentId,
      branch_id: input.branchId,
      professional_id: input.professionalId,
      start_at: input.startAt.toISOString(),
      end_at: input.endAt.toISOString(),
    },
  });
}

export async function waivePolicyFee(
  db: Kysely<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly feeId: string;
    readonly reason: string;
    readonly decrementCounter?: boolean | undefined;
    readonly managerWaiveLimitCents?: bigint | null | undefined;
    readonly actor: {
      readonly id: string;
      readonly profile: 'manager' | 'owner' | 'finance_ops';
      readonly ip: string;
      readonly requestId: string;
      readonly correlationId: string;
    };
  },
): Promise<{ readonly fee_id: string; readonly state: 'waived' }> {
  if (input.reason.trim().length < 5) {
    throw new AppError('scheduling.policy_waive_reason_required', 422);
  }
  const now = new Date();
  return db.transaction().execute(async (trx) => {
    const fee = await trx
      .selectFrom('scheduling_policy_fee')
      .selectAll()
      .where('fee_id', '=', uuidToBin(input.feeId))
      .forUpdate()
      .executeTakeFirst();
    if (!fee) throw new AppError('platform.not_found', 404);
    if (fee.state === 'waived' || fee.state === 'reverted') {
      throw new AppError('scheduling.policy_fee_already_settled', 409);
    }
    const amount = BigInt(fee.amount_cents);
    if (
      input.actor.profile === 'manager' &&
      input.managerWaiveLimitCents !== null &&
      input.managerWaiveLimitCents !== undefined &&
      amount > input.managerWaiveLimitCents
    ) {
      throw new AppError('scheduling.policy_waive_limit_exceeded', 403);
    }

    await trx
      .updateTable('scheduling_policy_fee')
      .set({
        state: 'waived',
        reason: input.reason,
        decided_by: uuidToBin(input.actor.id),
        decided_at: now,
      })
      .where('fee_id', '=', fee.fee_id)
      .execute();

    if (input.decrementCounter && fee.kind === 'no_show') {
      await decrementNoShowCounter(trx, binToUuid(fee.business_id), binToUuid(fee.consumer_id), now);
    }

    await record(trx as never, DOMAIN, {
      category: 'financial',
      action: 'policy.fee.waive',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'scheduling_policy_fee', id: input.feeId },
      justification: input.reason,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
      details: { amount_cents: amount.toString(), decrement_counter: Boolean(input.decrementCounter) },
    });

    await publishPolicyEvent(trx, {
      eventType: 'scheduling.policy_fee.changed.v1',
      tenantId: input.tenantId,
      actor: { id: input.actor.id, type: input.actor.profile },
      correlationId: input.actor.correlationId,
      data: {
        fee_id: input.feeId,
        appointment_id: binToUuid(fee.appointment_id),
        kind: fee.kind,
        state: 'waived',
        amount: { amount_cents: Number(amount), currency: fee.currency },
        reason: input.reason,
      },
    });

    return { fee_id: input.feeId, state: 'waived' };
  });
}

export async function revertPolicyFee(
  trx: Transaction<SchedulingTenantDb>,
  input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly reason: string;
    readonly actorId: string;
    readonly correlationId: string;
  },
): Promise<void> {
  const now = new Date();
  const fees = await trx
    .selectFrom('scheduling_policy_fee')
    .selectAll()
    .where('appointment_id', '=', uuidToBin(input.appointmentId))
    .where('state', 'in', ['applied', 'suspended', 'charged'])
    .forUpdate()
    .execute();

  for (const fee of fees) {
    await trx
      .updateTable('scheduling_policy_fee')
      .set({
        state: 'reverted',
        reason: input.reason,
        decided_by: uuidToBin(input.actorId),
        decided_at: now,
      })
      .where('fee_id', '=', fee.fee_id)
      .execute();

    await publishPolicyEvent(trx, {
      eventType: 'scheduling.policy_fee.changed.v1',
      tenantId: input.tenantId,
      actor: { id: input.actorId, type: 'staff' },
      correlationId: input.correlationId,
      data: {
        fee_id: binToUuid(fee.fee_id),
        appointment_id: input.appointmentId,
        kind: fee.kind,
        state: 'reverted',
        amount: { amount_cents: Number(fee.amount_cents), currency: fee.currency },
        reason: input.reason,
      },
    });
  }
}

import { AppError } from '@koovela/platform-errors';
import { publishPolicyEvent } from './outbox.ts';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Transaction } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

export interface RecordAcceptanceInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly policyVersionId: string;
  readonly textSha256: string;
  readonly ip: string | null;
  readonly device: string | null;
  readonly channel: 'consumer' | 'staff_informed';
  readonly staffId?: string | null | undefined;
  readonly actorId: string;
  readonly correlationId: string;
  readonly now?: Date | undefined;
}

export async function recordPolicyAcceptance(
  trx: Transaction<SchedulingTenantDb>,
  input: RecordAcceptanceInput,
): Promise<void> {
  if (input.channel === 'staff_informed' && !input.staffId) {
    throw new AppError('scheduling.policy_staff_id_required', 422);
  }
  const acceptedAt = input.now ?? new Date();
  await trx
    .insertInto('scheduling_policy_acceptance')
    .values({
      appointment_id: uuidToBin(input.appointmentId),
      policy_version_id: uuidToBin(input.policyVersionId),
      text_sha256: input.textSha256,
      ip: input.ip,
      device: input.device,
      accepted_at: acceptedAt,
      channel: input.channel,
      staff_id: input.staffId ? uuidToBin(input.staffId) : null,
    })
    .ignore()
    .execute();

  await publishPolicyEvent(trx, {
    eventType: 'scheduling.policy.accepted.v1',
    tenantId: input.tenantId,
    actor: { id: input.actorId, type: input.channel === 'consumer' ? 'consumer' : 'staff' },
    correlationId: input.correlationId,
    data: {
      appointment_id: input.appointmentId,
      policy_version_id: input.policyVersionId,
      channel: input.channel,
    },
  });
}

export async function hasPolicyAcceptance(
  trx: Transaction<SchedulingTenantDb>,
  appointmentId: string,
): Promise<boolean> {
  const row = await trx
    .selectFrom('scheduling_policy_acceptance')
    .select(['appointment_id'])
    .where('appointment_id', '=', uuidToBin(appointmentId))
    .executeTakeFirst();
  return Boolean(row);
}

import type {
  DepositKind,
  FeeForm,
  PolicyExceptionInput,
  PolicyServiceDepositModeInput,
} from '@koovela/domain-policy';
import { AppError } from '@koovela/platform-errors';
import type { Kysely } from 'kysely';
import type { SchedulingGlobalDb, SchedulingTenantDb } from '../db.ts';
import { getAllowedFeeForms } from './settings.ts';
import { createPolicyVersion, type PolicyVersionRecord } from './versions.ts';

export interface ConfigurePolicyInput {
  readonly tenantId: string;
  readonly businessId: string;
  readonly authorId: string;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly isHealth: boolean;
  readonly healthDepositCents?: bigint | null | undefined;
  readonly freeCancelHours: number;
  readonly freeRescheduleHours: number;
  readonly rescheduleLimit: number | null;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly lateCancelFeePct: number;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly noShowFeePct: number;
  readonly graceMinutes: number;
  readonly blockAppCancelOutsideWindow: boolean;
  readonly feeForm: FeeForm;
  readonly depositKind?: DepositKind | undefined;
  readonly depositValue?: bigint | undefined;
  readonly depositPaymentMinutes?: number | undefined;
  readonly requireDepositAfterNoShows?: number | null | undefined;
  readonly serviceDepositModes?: readonly PolicyServiceDepositModeInput[] | undefined;
  readonly exceptions?: readonly PolicyExceptionInput[] | undefined;
  readonly validFrom?: Date | undefined;
}

export async function configurePolicy(
  db: Kysely<SchedulingTenantDb>,
  input: ConfigurePolicyInput,
  platformDb: Kysely<SchedulingGlobalDb>,
): Promise<PolicyVersionRecord> {
  if (input.isHealth) {
    if (input.lateCancelFeePct > 0 || input.noShowFeePct > 0) {
      throw new AppError('scheduling.policy_health_no_pct_fee', 422);
    }
    if (input.feeForm === 'retain_deposit_and_charge_card') {
      throw new AppError('scheduling.policy_health_no_card_charge', 422);
    }
  } else {
    const allowed = (await getAllowedFeeForms(platformDb)).allowed_forms;
    if (!allowed.includes(input.feeForm)) {
      throw new AppError('scheduling.policy_fee_form_not_allowed', 422);
    }
  }

  return createPolicyVersion(db, {
    tenantId: input.tenantId,
    businessId: input.businessId,
    authorId: input.authorId,
    authorProfile: 'owner',
    ip: input.ip,
    requestId: input.requestId,
    correlationId: input.correlationId,
    freeCancelHours: input.freeCancelHours,
    freeRescheduleHours: input.freeRescheduleHours,
    rescheduleLimit: input.rescheduleLimit,
    lateCancelFeePct: input.isHealth ? 0 : input.lateCancelFeePct,
    noShowFeePct: input.isHealth ? 0 : input.noShowFeePct,
    graceMinutes: input.graceMinutes,
    blockAppCancelOutsideWindow: input.isHealth ? false : input.blockAppCancelOutsideWindow,
    feeForm: input.isHealth ? 'retain_deposit' : input.feeForm,
    depositKind: input.depositKind ?? 'percent',
    depositValue: input.depositValue ?? 0n,
    depositPaymentMinutes: input.depositPaymentMinutes ?? 10,
    requireDepositAfterNoShows: input.requireDepositAfterNoShows ?? null,
    serviceDepositModes: input.isHealth ? [] : (input.serviceDepositModes ?? []),
    exceptions: input.exceptions ?? [],
    validFrom: input.validFrom ?? new Date(),
    isHealth: input.isHealth,
    healthDepositCents: input.healthDepositCents,
  });
}

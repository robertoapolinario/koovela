import { randomUUID } from 'node:crypto';
import type {
  DepositKind,
  FeeForm,
  PolicyExceptionInput,
  PolicyServiceDepositModeInput,
  PolicyVersionInput,
} from '@koovela/domain-policy';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { publishPolicyEvent } from './outbox.ts';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { DOMAIN } from '../domain.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { renderPolicyDisplayText } from './display-text.ts';

export interface CreatePolicyVersionInput {
  readonly tenantId: string;
  readonly businessId: string;
  readonly authorId: string;
  readonly authorProfile: 'owner' | 'system';
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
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
  readonly depositKind: DepositKind;
  readonly depositValue: bigint;
  readonly depositPaymentMinutes: number;
  readonly requireDepositAfterNoShows: number | null;
  readonly serviceDepositModes: readonly PolicyServiceDepositModeInput[];
  readonly exceptions: readonly PolicyExceptionInput[];
  readonly validFrom: Date;
  readonly now?: Date | undefined;
  readonly isHealth?: boolean | undefined;
  readonly healthDepositCents?: bigint | null | undefined;
}

export interface PolicyVersionRecord extends PolicyVersionInput {
  readonly policy_id: string;
  readonly number: number;
  readonly display_text: string;
  readonly display_text_sha256: string;
  readonly valid_from: Date;
  readonly status: 'scheduled' | 'active' | 'superseded';
  readonly author_id: string;
  readonly created_at: Date;
}

export async function createPolicyVersion(
  db: Kysely<SchedulingTenantDb>,
  input: CreatePolicyVersionInput,
): Promise<PolicyVersionRecord> {
  if (input.freeCancelHours < 0 || input.freeCancelHours > 168) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (input.freeRescheduleHours < 0 || input.freeRescheduleHours > 168) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (input.rescheduleLimit !== null && (input.rescheduleLimit < 0 || input.rescheduleLimit > 5)) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (input.lateCancelFeePct < 0 || input.lateCancelFeePct > 100 || input.noShowFeePct < 0 || input.noShowFeePct > 100) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (input.graceMinutes < 5 || input.graceMinutes > 60) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (input.depositPaymentMinutes < 5 || input.depositPaymentMinutes > 30) {
    throw new AppError('scheduling.policy_invalid', 422);
  }
  if (
    input.requireDepositAfterNoShows !== null &&
    (input.requireDepositAfterNoShows < 1 || input.requireDepositAfterNoShows > 5)
  ) {
    throw new AppError('scheduling.policy_invalid', 422);
  }

  const now = input.now ?? new Date();
  const status: 'scheduled' | 'active' = input.validFrom.getTime() > now.getTime() ? 'scheduled' : 'active';
  const rendered = renderPolicyDisplayText({
    free_cancel_hours: input.freeCancelHours,
    free_reschedule_hours: input.freeRescheduleHours,
    reschedule_limit: input.rescheduleLimit,
    late_cancel_fee_pct: input.lateCancelFeePct,
    no_show_fee_pct: input.noShowFeePct,
    grace_minutes: input.graceMinutes,
    fee_form: input.feeForm,
    is_health: input.isHealth,
    health_deposit_cents: input.healthDepositCents,
  });

  return db.transaction().execute(async (trx) => {
    const bizBin = uuidToBin(input.businessId);
    const pol = await trx
      .selectFrom('scheduling_policy')
      .select(['policy_id'])
      .where('business_id', '=', bizBin)
      .forUpdate()
      .executeTakeFirst();

    let policyId: string;
    if (!pol) {
      policyId = randomUUID();
      await trx
        .insertInto('scheduling_policy')
        .values({ policy_id: uuidToBin(policyId), business_id: bizBin })
        .execute();
    } else {
      policyId = binToUuid(pol.policy_id);
    }

    const lastVer = await trx
      .selectFrom('scheduling_policy_version')
      .select(['number'])
      .where('policy_id', '=', uuidToBin(policyId))
      .orderBy('number', 'desc')
      .limit(1)
      .executeTakeFirst();
    const nextNumber = (lastVer?.number ?? 0) + 1;

    if (status === 'active') {
      await trx
        .updateTable('scheduling_policy_version')
        .set({ status: 'superseded' })
        .where('policy_id', '=', uuidToBin(policyId))
        .where('status', '=', 'active')
        .execute();
    }

    const versionId = randomUUID();
    const verBin = uuidToBin(versionId);
    await trx
      .insertInto('scheduling_policy_version')
      .values({
        policy_version_id: verBin,
        policy_id: uuidToBin(policyId),
        number: nextNumber,
        free_cancel_hours: input.freeCancelHours,
        free_reschedule_hours: input.freeRescheduleHours,
        reschedule_limit: input.rescheduleLimit,
        late_cancel_fee_pct: input.lateCancelFeePct,
        no_show_fee_pct: input.noShowFeePct,
        grace_minutes: input.graceMinutes,
        block_app_cancel_outside_window: input.blockAppCancelOutsideWindow ? 1 : 0,
        fee_form: input.feeForm,
        deposit_kind: input.depositKind,
        deposit_value: input.depositValue,
        deposit_payment_minutes: input.depositPaymentMinutes,
        require_deposit_after_no_shows: input.requireDepositAfterNoShows,
        display_text: rendered.display_text,
        display_text_sha256: rendered.display_text_sha256,
        valid_from: input.validFrom,
        status,
        author_id: uuidToBin(input.authorId),
      })
      .execute();

    for (const m of input.serviceDepositModes) {
      await trx
        .insertInto('scheduling_policy_service_deposit_mode')
        .values({ policy_version_id: verBin, service_id: uuidToBin(m.service_id), mode: m.mode })
        .execute();
    }

    for (const e of input.exceptions) {
      await trx
        .insertInto('scheduling_policy_exception')
        .values({
          policy_version_id: verBin,
          target_kind: e.target_kind,
          target_id: uuidToBin(e.target_id),
          scope: e.scope,
        })
        .execute();
    }

    await record(trx as never, DOMAIN, {
      category: 'tenant_admin',
      action: 'policy.update',
      result: 'allowed',
      actor: { id: input.authorId, profile: input.authorProfile },
      target: { type: 'scheduling_policy_version', id: versionId },
      justification: `Nova versão ${nextNumber} da política (${status})`,
      ip: input.ip,
      requestId: input.requestId,
      correlationId: input.correlationId,
      details: { business_id: input.businessId, number: nextNumber, status, valid_from: input.validFrom.toISOString() },
    });

    await publishPolicyEvent(trx, {
      eventType: 'scheduling.policy.changed.v1',
      tenantId: input.tenantId,
      actor: { id: input.authorId, type: input.authorProfile },
      correlationId: input.correlationId,
      data: {
        policy_version_id: versionId,
        business_id: input.businessId,
        number: nextNumber,
        valid_from: input.validFrom.toISOString(),
        status,
      },
    });

    return {
      policy_version_id: versionId,
      policy_id: policyId,
      number: nextNumber,
      free_cancel_hours: input.freeCancelHours,
      free_reschedule_hours: input.freeRescheduleHours,
      reschedule_limit: input.rescheduleLimit,
      late_cancel_fee_pct: input.lateCancelFeePct,
      no_show_fee_pct: input.noShowFeePct,
      grace_minutes: input.graceMinutes,
      block_app_cancel_outside_window: input.blockAppCancelOutsideWindow,
      fee_form: input.feeForm,
      deposit_kind: input.depositKind,
      deposit_value: Number(input.depositValue),
      deposit_payment_minutes: input.depositPaymentMinutes,
      require_deposit_after_no_shows: input.requireDepositAfterNoShows,
      display_text: rendered.display_text,
      display_text_sha256: rendered.display_text_sha256,
      valid_from: input.validFrom,
      status,
      author_id: input.authorId,
      created_at: now,
      service_deposit_modes: [...input.serviceDepositModes],
      exceptions: [...input.exceptions],
    };
  });
}

async function hydrateVersion(
  db: Kysely<SchedulingTenantDb>,
  row: SchedulingTenantDb['scheduling_policy_version'] extends infer R ? { [K in keyof R]: unknown } : never,
): Promise<PolicyVersionRecord> {
  const r = row as unknown as {
    policy_version_id: Buffer;
    policy_id: Buffer;
    number: number;
    free_cancel_hours: number;
    free_reschedule_hours: number;
    reschedule_limit: number | null;
    // eslint-disable-next-line koovela/no-number-money
    late_cancel_fee_pct: number;
    // eslint-disable-next-line koovela/no-number-money
    no_show_fee_pct: number;
    grace_minutes: number;
    block_app_cancel_outside_window: number | boolean;
    fee_form: FeeForm;
    deposit_kind: DepositKind;
    deposit_value: bigint | number | string;
    deposit_payment_minutes: number;
    require_deposit_after_no_shows: number | null;
    display_text: string;
    display_text_sha256: string;
    valid_from: Date;
    status: 'scheduled' | 'active' | 'superseded';
    author_id: Buffer;
    created_at: Date;
  };
  const modes = await db
    .selectFrom('scheduling_policy_service_deposit_mode')
    .select(['service_id', 'mode'])
    .where('policy_version_id', '=', r.policy_version_id)
    .execute();
  const excs = await db
    .selectFrom('scheduling_policy_exception')
    .select(['target_kind', 'target_id', 'scope'])
    .where('policy_version_id', '=', r.policy_version_id)
    .execute();

  return {
    policy_version_id: binToUuid(r.policy_version_id),
    policy_id: binToUuid(r.policy_id),
    number: Number(r.number),
    free_cancel_hours: Number(r.free_cancel_hours),
    free_reschedule_hours: Number(r.free_reschedule_hours),
    reschedule_limit: r.reschedule_limit === null ? null : Number(r.reschedule_limit),
    late_cancel_fee_pct: Number(r.late_cancel_fee_pct),
    no_show_fee_pct: Number(r.no_show_fee_pct),
    grace_minutes: Number(r.grace_minutes),
    block_app_cancel_outside_window: Boolean(r.block_app_cancel_outside_window),
    fee_form: r.fee_form,
    deposit_kind: r.deposit_kind,
    deposit_value: Number(r.deposit_value),
    deposit_payment_minutes: Number(r.deposit_payment_minutes),
    require_deposit_after_no_shows:
      r.require_deposit_after_no_shows === null ? null : Number(r.require_deposit_after_no_shows),
    display_text: r.display_text,
    display_text_sha256: r.display_text_sha256,
    valid_from: new Date(r.valid_from),
    status: r.status,
    author_id: binToUuid(r.author_id),
    created_at: new Date(r.created_at),
    service_deposit_modes: modes.map((m) => ({ service_id: binToUuid(m.service_id), mode: m.mode })),
    exceptions: excs.map((e) => ({
      target_kind: e.target_kind,
      target_id: binToUuid(e.target_id),
      scope: e.scope,
    })),
  };
}

export async function getActivePolicyVersionAt(
  db: Kysely<SchedulingTenantDb>,
  businessId: string,
  at: Date,
): Promise<PolicyVersionRecord | null> {
  const pol = await db
    .selectFrom('scheduling_policy')
    .select(['policy_id'])
    .where('business_id', '=', uuidToBin(businessId))
    .executeTakeFirst();
  if (!pol) return null;

  const ver = await db
    .selectFrom('scheduling_policy_version')
    .selectAll()
    .where('policy_id', '=', pol.policy_id)
    .where('valid_from', '<=', at)
    .orderBy('number', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!ver) return null;
  return hydrateVersion(db, ver as never);
}

export async function getPolicyVersionById(
  db: Kysely<SchedulingTenantDb>,
  policyVersionId: string,
): Promise<PolicyVersionRecord | null> {
  const ver = await db
    .selectFrom('scheduling_policy_version')
    .selectAll()
    .where('policy_version_id', '=', uuidToBin(policyVersionId))
    .executeTakeFirst();
  if (!ver) return null;
  return hydrateVersion(db, ver as never);
}

export async function listPolicyVersions(
  db: Kysely<SchedulingTenantDb>,
  businessId: string,
): Promise<PolicyVersionRecord[]> {
  const pol = await db
    .selectFrom('scheduling_policy')
    .select(['policy_id'])
    .where('business_id', '=', uuidToBin(businessId))
    .executeTakeFirst();
  if (!pol) return [];

  const rows = await db
    .selectFrom('scheduling_policy_version')
    .selectAll()
    .where('policy_id', '=', pol.policy_id)
    .orderBy('number', 'desc')
    .execute();
  return Promise.all(rows.map((r) => hydrateVersion(db, r as never)));
}

export type FeeForm = 'retain_deposit' | 'retain_deposit_and_charge_card' | 'record_only';
export type DepositKind = 'percent' | 'fixed';
export type ServiceDepositMode = 'none' | 'all' | 'new_or_recent_no_show';
export type ExceptionTargetKind = 'service' | 'consumer';
export type ExceptionScope = 'fee' | 'deposit' | 'both';

export interface PolicyExceptionInput {
  readonly target_kind: ExceptionTargetKind;
  readonly target_id: string;
  readonly scope: ExceptionScope;
}

export interface PolicyServiceDepositModeInput {
  readonly service_id: string;
  readonly mode: ServiceDepositMode;
}

export interface PolicyVersionInput {
  readonly policy_version_id: string;
  readonly free_cancel_hours: number;
  readonly free_reschedule_hours: number;
  readonly reschedule_limit: number | null;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100, não é valor monetário
  readonly late_cancel_fee_pct: number;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100, não é valor monetário
  readonly no_show_fee_pct: number;
  readonly grace_minutes: number;
  readonly block_app_cancel_outside_window: boolean;
  readonly fee_form: FeeForm;
  readonly deposit_kind: DepositKind;
  readonly deposit_value: number;
  readonly deposit_payment_minutes: number;
  readonly require_deposit_after_no_shows: number | null;
  readonly exceptions: readonly PolicyExceptionInput[];
  readonly service_deposit_modes: readonly PolicyServiceDepositModeInput[];
}

export interface PolicyAppointmentInput {
  readonly appointment_id: string;
  readonly service_id: string;
  readonly consumer_id: string;
  readonly start_at: Date;
  readonly price_cents: bigint;
  readonly deposit_paid_cents: bigint;
  readonly reschedule_count: number;
  readonly is_package: boolean;
  readonly is_health: boolean;
  readonly health_deposit_cents: bigint | null;
  readonly cancelled_by?: 'consumer' | 'business' | undefined;
}

export interface PolicyConsumerHistoryInput {
  readonly no_show_count_12m: number;
  readonly has_recent_no_show_90d: boolean;
  readonly is_new_consumer: boolean;
}

export type ConsequenceKind =
  | 'free'
  | 'late_fee'
  | 'no_show_fee'
  | 'deposit_retained'
  | 'session_consumed'
  | 'health_deposit_retained';

export interface PolicyEvaluation {
  readonly policy_version_id: string;
  readonly can_cancel: boolean;
  readonly can_reschedule: boolean;
  readonly reschedules_left: number | null;
  readonly deadline_free_at: Date;
  readonly reschedule_free_until: Date;
  readonly deposit_required: boolean;
  readonly deposit_cents: bigint;
  readonly consequence: {
    readonly kind: ConsequenceKind;
    readonly fee_cents: bigint;
    readonly retained_cents: bigint;
    readonly refunded_cents: bigint;
    readonly form: FeeForm;
  };
}

function isExempt(
  exceptions: readonly PolicyExceptionInput[],
  serviceId: string,
  consumerId: string,
  aspect: 'fee' | 'deposit',
): boolean {
  const match = (e: PolicyExceptionInput) => e.scope === 'both' || e.scope === aspect;
  const consumerEx = exceptions.find((e) => e.target_kind === 'consumer' && e.target_id === consumerId && match(e));
  if (consumerEx) return true;
  const serviceEx = exceptions.find((e) => e.target_kind === 'service' && e.target_id === serviceId && match(e));
  return Boolean(serviceEx);
}

export function computeRequiredDeposit(
  policy: PolicyVersionInput,
  appt: Pick<PolicyAppointmentInput, 'service_id' | 'consumer_id' | 'price_cents' | 'is_health' | 'health_deposit_cents' | 'is_package'>,
  history: PolicyConsumerHistoryInput,
): { readonly deposit_required: boolean; readonly deposit_cents: bigint } {
  if (appt.is_package) return { deposit_required: false, deposit_cents: 0n };
  if (appt.is_health) {
    // D48: em saúde, vale o sinal configurado dentro da faixa do back-office; sem faixa/valor, sem sinal.
    const hd = appt.health_deposit_cents ?? 0n;
    return hd > 0n ? { deposit_required: true, deposit_cents: hd } : { deposit_required: false, deposit_cents: 0n };
  }
  if (isExempt(policy.exceptions, appt.service_id, appt.consumer_id, 'deposit')) {
    return { deposit_required: false, deposit_cents: 0n };
  }
  const nRule =
    policy.require_deposit_after_no_shows !== null &&
    history.no_show_count_12m >= policy.require_deposit_after_no_shows;
  const svcMode = policy.service_deposit_modes.find((m) => m.service_id === appt.service_id)?.mode ?? 'none';
  const modeRequires =
    svcMode === 'all' ||
    (svcMode === 'new_or_recent_no_show' && (history.is_new_consumer || history.has_recent_no_show_90d));
  if (!nRule && !modeRequires) return { deposit_required: false, deposit_cents: 0n };

  const cents =
    policy.deposit_kind === 'percent'
      ? (appt.price_cents * BigInt(policy.deposit_value)) / 100n
      : BigInt(policy.deposit_value);
  const clamped = cents > appt.price_cents ? appt.price_cents : cents < 0n ? 0n : cents;
  return clamped > 0n ? { deposit_required: true, deposit_cents: clamped } : { deposit_required: false, deposit_cents: 0n };
}

export function evaluatePolicy(
  policy: PolicyVersionInput,
  appt: PolicyAppointmentInput,
  now: Date,
  history: PolicyConsumerHistoryInput,
  action: 'cancel' | 'reschedule' | 'no_show' = 'cancel',
): PolicyEvaluation {
  const deadlineFreeAt = new Date(appt.start_at.getTime() - policy.free_cancel_hours * 3600_000);
  const rescheduleFreeUntil = new Date(appt.start_at.getTime() - policy.free_reschedule_hours * 3600_000);
  const reschedulesLeft =
    policy.reschedule_limit === null ? null : Math.max(0, policy.reschedule_limit - appt.reschedule_count);
  const inFreeCancelWindow = now.getTime() <= deadlineFreeAt.getTime();
  const inFreeRescheduleWindow = now.getTime() <= rescheduleFreeUntil.getTime();
  const canCancel = appt.cancelled_by === 'business' || inFreeCancelWindow || !policy.block_app_cancel_outside_window;
  const canReschedule = inFreeRescheduleWindow && (reschedulesLeft === null || reschedulesLeft > 0);
  const dep = computeRequiredDeposit(policy, appt, history);

  const freeResult = (kind: ConsequenceKind = 'free'): PolicyEvaluation => ({
    policy_version_id: policy.policy_version_id,
    can_cancel: canCancel,
    can_reschedule: canReschedule,
    reschedules_left: reschedulesLeft,
    deadline_free_at: deadlineFreeAt,
    reschedule_free_until: rescheduleFreeUntil,
    deposit_required: dep.deposit_required,
    deposit_cents: dep.deposit_cents,
    consequence: {
      kind,
      fee_cents: 0n,
      retained_cents: 0n,
      refunded_cents: appt.deposit_paid_cents,
      form: policy.fee_form,
    },
  });

  if (appt.cancelled_by === 'business') return freeResult('free');
  if (action === 'cancel' && inFreeCancelWindow) return freeResult('free');
  if (action === 'reschedule') return freeResult('free');

  if (appt.is_package && action === 'no_show') {
    return {
      ...freeResult('session_consumed'),
    };
  }

  if (appt.is_health) {
    if (appt.deposit_paid_cents > 0n) {
      return {
        policy_version_id: policy.policy_version_id,
        can_cancel: canCancel,
        can_reschedule: canReschedule,
        reschedules_left: reschedulesLeft,
        deadline_free_at: deadlineFreeAt,
        reschedule_free_until: rescheduleFreeUntil,
        deposit_required: dep.deposit_required,
        deposit_cents: dep.deposit_cents,
        consequence: {
          kind: 'health_deposit_retained',
          fee_cents: 0n,
          retained_cents: appt.deposit_paid_cents,
          refunded_cents: 0n,
          form: 'retain_deposit',
        },
      };
    }
    return freeResult('free');
  }

  if (isExempt(policy.exceptions, appt.service_id, appt.consumer_id, 'fee')) {
    return freeResult('free');
  }

  const pct = action === 'no_show' ? policy.no_show_fee_pct : policy.late_cancel_fee_pct;
  const rawFee = (appt.price_cents * BigInt(pct)) / 100n;
  let feeCents = rawFee > appt.price_cents ? appt.price_cents : rawFee < 0n ? 0n : rawFee;
  if (policy.fee_form === 'retain_deposit' && feeCents > appt.deposit_paid_cents) {
    feeCents = appt.deposit_paid_cents;
  }

  if (feeCents === 0n) return freeResult('free');

  const retained = feeCents <= appt.deposit_paid_cents ? feeCents : appt.deposit_paid_cents;
  const refunded = appt.deposit_paid_cents - retained;
  const kind: ConsequenceKind =
    action === 'no_show'
      ? 'no_show_fee'
      : policy.fee_form === 'retain_deposit' && retained === appt.deposit_paid_cents && appt.deposit_paid_cents > 0n
        ? 'deposit_retained'
        : 'late_fee';

  return {
    policy_version_id: policy.policy_version_id,
    can_cancel: canCancel,
    can_reschedule: canReschedule,
    reschedules_left: reschedulesLeft,
    deadline_free_at: deadlineFreeAt,
    reschedule_free_until: rescheduleFreeUntil,
    deposit_required: dep.deposit_required,
    deposit_cents: dep.deposit_cents,
    consequence: {
      kind,
      fee_cents: feeCents,
      retained_cents: retained,
      refunded_cents: refunded,
      form: policy.fee_form,
    },
  };
}

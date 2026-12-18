import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { money, type Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import { getUsableSavedCard, ownedBy } from '../checkout/cards.ts';
import { buildJournalEntry, type ImmutableJournalEntry } from '../ledger/journal.ts';
import { extractMoneyCents, persistJournalEntry } from '../ledger/persist.ts';
import { executePolicyRefund } from '../refunds/policy-refund.ts';
import { forAppointment, paymentAppointment } from '../checkout/payment-appointment.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';
const POLICY_FEE_CONFIG_ID = 'policy_fee_000000000000000'; // 26 chars (CHAR(26))

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export const policyFeeFormSchema = z.enum([
  'retain_deposit',
  'retain_deposit_and_charge_card',
  'record_only',
]);

export const policyFeeStateSchema = z.enum(['applied', 'suspended', 'reverted', 'waived']);

export const policyFeeChangedEventSchema = z.object({
  event_id: z.string().min(1).optional(),
  event_type: z
    .enum([
      'scheduling.policy_fee.changed.v1',
      'scheduling.policy_fee.applied.v1',
      'scheduling.policy_fee.suspended.v1',
      'scheduling.policy_fee.reverted.v1',
      'scheduling.policy_fee.waived.v1',
    ])
    .default('scheduling.policy_fee.changed.v1'),
  tenant_id: z.string().min(1),
  correlation_id: z.string().min(1).optional(),
  occurred_at: z.string().optional(),
  data: z.object({
    fee_id: z.string().min(1),
    appointment_id: z.string().min(1),
    consumer_id: z.string().min(1).optional(),
    saved_card_id: z.string().min(1).optional(),
    kind: z.enum(['late_cancel', 'no_show']),
    state: policyFeeStateSchema.optional(),
    amount: z.object({
      amount_cents: z.number().int().nonnegative(),
      currency: z.string().min(1).default('BRL'),
    }),
    form: policyFeeFormSchema.optional(),
    deposit_refund: z
      .object({
        amount_cents: z.number().int().nonnegative(),
        currency: z.string().min(1).default('BRL'),
      })
      .optional(),
    reason_code: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
  }),
});

export type PolicyFeeChangedEvent = z.infer<typeof policyFeeChangedEventSchema>;
export type PolicyFeeForm = z.infer<typeof policyFeeFormSchema>;
export type PolicyFeeState = z.infer<typeof policyFeeStateSchema>;

export interface PolicyFeeExecutionDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly persistJournalEntry?:
    | ((
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        trx: Transaction<any>,
        entry: ImmutableJournalEntry,
      ) => Promise<string>)
    | undefined;
  readonly now?: (() => Date) | undefined;
}

export type PolicyFeeExecutionAction =
  | 'recorded_only'
  | 'retained_full_deposit'
  | 'retained_with_partial_refund'
  | 'charged_saved_card'
  | 'already_charged'
  | 'skipped_no_fee_consent'
  | 'skipped_no_saved_card'
  | 'skipped_no_consumer'
  | 'card_charge_refused'
  | 'suspended_noop'
  | 'refunded_on_waived'
  | 'refunded_on_reverted';

export interface PolicyFeeExecutionResult {
  readonly action: PolicyFeeExecutionAction;
  readonly feeId: string;
  readonly appointmentId: string;
  readonly state: PolicyFeeState;
  readonly retainedCents: bigint;
  readonly refundedCents: bigint;
  readonly chargedCents: bigint;
  readonly refundIds: readonly string[];
  readonly feePaymentId: string | null;
}

function resolveStateFromEvent(event: PolicyFeeChangedEvent): PolicyFeeState {
  if (event.data.state) {
    return event.data.state;
  }
  switch (event.event_type) {
    case 'scheduling.policy_fee.suspended.v1':
      return 'suspended';
    case 'scheduling.policy_fee.reverted.v1':
      return 'reverted';
    case 'scheduling.policy_fee.waived.v1':
      return 'waived';
    case 'scheduling.policy_fee.applied.v1':
    case 'scheduling.policy_fee.changed.v1':
      return 'applied';
  }
}

async function getRefundableForPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDb: Kysely<any>,
  paymentId: string,
  grossCents: bigint,
): Promise<bigint> {
  const settledRows = await tenantDb
    .selectFrom('payments_refund')
    .select(['amount_cents'])
    .where('payment_id', '=', paymentId)
    .where('state', '=', 'settled')
    .execute();

  let settled = 0n;
  for (const row of settledRows) {
    settled += BigInt(row.amount_cents);
  }
  const remaining = grossCents - settled;
  return remaining > 0n ? remaining : 0n;
}

type ResolvedFeeCard =
  | { readonly status: 'usable'; readonly card: Awaited<ReturnType<typeof getUsableSavedCard>> }
  | { readonly status: 'no_saved_card' }
  | { readonly status: 'no_fee_consent' };

async function resolveUsableFeeCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  consumerId: string,
  explicitCardId: string | undefined,
  fallbackCardId: string | null,
  now: Date,
): Promise<ResolvedFeeCard> {
  if (explicitCardId) {
    try {
      const card = await getUsableSavedCard(platformDb, consumerId, explicitCardId, 'fee', now);
      return { status: 'usable', card };
    } catch (err) {
      if (err instanceof AppError && err.code.startsWith('payments.card_')) {
        return { status: 'no_fee_consent' };
      }
      throw err;
    }
  }

  if (fallbackCardId) {
    try {
      const card = await getUsableSavedCard(platformDb, consumerId, fallbackCardId, 'fee', now);
      return { status: 'usable', card };
    } catch (err) {
      if (!(err instanceof AppError && err.code.startsWith('payments.card_'))) {
        throw err;
      }
      // Deposit card lacks fee consent or is unusable — fall back to consumer's other consented cards.
    }
  }

  const consentedCards = await platformDb
    .selectFrom('payments_saved_card')
    .select(['id'])
    .where(ownedBy(consumerId))
    .where('removed_at', 'is', null)
    .where('blocked_at', 'is', null)
    .where('consent_fee_at', 'is not', null)
    .orderBy('created_at', 'desc')
    .execute();

  for (const row of consentedCards) {
    try {
      const card = await getUsableSavedCard(platformDb, consumerId, String(row.id), 'fee', now);
      return { status: 'usable', card };
    } catch (err) {
      if (!(err instanceof AppError && err.code.startsWith('payments.card_'))) {
        throw err;
      }
    }
  }

  const anyCard = await platformDb
    .selectFrom('payments_saved_card')
    .select(['id'])
    .where(ownedBy(consumerId))
    .where('removed_at', 'is', null)
    .limit(1)
    .executeTakeFirst();

  return anyCard ? { status: 'no_fee_consent' } : { status: 'no_saved_card' };
}

/**
 * Consumer of `scheduling.policy_fee.changed` (Spec 010 -> Spec 012 US5, T040):
 * - Executes the frozen `form` (`record_only`, `retain_deposit`, `retain_deposit_and_charge_card`).
 * - Strictly gates saved-card fee charges on `getUsableSavedCard(..., 'fee', now)` (`consent_fee_at !== null`, REQ-PAG-027).
 * - Refunds excess deposit when `fee < deposit` proportionally (`REQ-PAG-051`).
 * - Refunds retained/charged amounts and reverses split on `waived` / `reverted` (`REQ-PAG-050`, `REQ-PAG-055`).
 */
export async function handlePolicyFeeChanged(
  deps: PolicyFeeExecutionDeps,
  rawPayload: unknown,
): Promise<PolicyFeeExecutionResult> {
  const event = policyFeeChangedEventSchema.parse(rawPayload);
  const state = resolveStateFromEvent(event);
  const now = deps.now ? deps.now() : event.occurred_at ? new Date(event.occurred_at) : new Date();
  const correlationId = event.correlation_id ?? event.event_id ?? randomUUID();
  const feeId = event.data.fee_id;
  const appointmentId = event.data.appointment_id;

  if (state === 'suspended') {
    return {
      action: 'suspended_noop',
      feeId,
      appointmentId,
      state,
      retainedCents: 0n,
      refundedCents: 0n,
      chargedCents: 0n,
      refundIds: [],
      feePaymentId: null,
    };
  }

  if (state === 'waived' || state === 'reverted') {
    const payments = await deps.tenantDb
      .selectFrom('payments_payment')
      .select(['id', 'amount_cents'])
      .where(forAppointment(appointmentId))
      .where('state', 'in', ['approved', 'partially_refunded'])
      .orderBy('created_at', 'asc')
      .execute();

    const origin = state === 'reverted' ? 'dispute' : 'policy';
    const reason = event.data.reason_code ?? event.data.reason ?? `policy_fee_${state}`;
    const refundIds: string[] = [];
    let totalRefunded = 0n;

    for (const payment of payments) {
      const paymentId = String(payment.id);
      const refundable = await getRefundableForPayment(
        deps.tenantDb,
        paymentId,
        BigInt(payment.amount_cents),
      );
      if (refundable <= 0n) {
        continue;
      }

      const refundRes = await executePolicyRefund(
        {
          tenantDb: deps.tenantDb,
          provider: deps.provider,
          persistJournalEntry: deps.persistJournalEntry,
        },
        {
          tenantId: event.tenant_id,
          paymentId,
          refundGrossCents: refundable,
          origin,
          idempotencyKey: `policy_fee_${state}:${feeId}:${paymentId}`,
          reason,
          correlationId,
          appointmentId,
          occurredAt: now,
        },
      );
      refundIds.push(refundRes.refundId);
      totalRefunded += refundRes.refundGrossCents;
    }

    return {
      action: state === 'waived' ? 'refunded_on_waived' : 'refunded_on_reverted',
      feeId,
      appointmentId,
      state,
      retainedCents: 0n,
      refundedCents: totalRefunded,
      chargedCents: 0n,
      refundIds,
      feePaymentId: null,
    };
  }

  // state === 'applied'
  const form: PolicyFeeForm = event.data.form ?? 'record_only';
  const feeCents = BigInt(event.data.amount.amount_cents);

  if (form === 'record_only') {
    return {
      action: 'recorded_only',
      feeId,
      appointmentId,
      state,
      retainedCents: 0n,
      refundedCents: 0n,
      chargedCents: 0n,
      refundIds: [],
      feePaymentId: null,
    };
  }

  const depositPayments = await deps.tenantDb
    .selectFrom('payments_payment')
    .select(['id', 'amount_cents', 'consumer_id', 'saved_card_id'])
    .where(forAppointment(appointmentId))
    .where('kind', 'in', ['deposit', 'booking_fee', 'full'])
    .where('state', 'in', ['approved', 'partially_refunded'])
    .orderBy('created_at', 'asc')
    .execute();

  let totalDepositAvailable = 0n;
  const paymentBalances: Array<{
    readonly id: string;
    readonly refundable: bigint;
    readonly consumerId: string | null;
    readonly savedCardId: string | null;
  }> = [];

  for (const p of depositPayments) {
    const id = String(p.id);
    const refundable = await getRefundableForPayment(deps.tenantDb, id, BigInt(p.amount_cents));
    totalDepositAvailable += refundable;
    paymentBalances.push({
      id,
      refundable,
      consumerId: p.consumer_id ? String(p.consumer_id) : null,
      savedCardId: p.saved_card_id ? String(p.saved_card_id) : null,
    });
  }

  const explicitDepositRefund =
    event.data.deposit_refund !== undefined ? BigInt(event.data.deposit_refund.amount_cents) : null;
  const excessDepositCents =
    explicitDepositRefund !== null
      ? explicitDepositRefund <= totalDepositAvailable
        ? explicitDepositRefund
        : totalDepositAvailable
      : totalDepositAvailable > feeCents
        ? totalDepositAvailable - feeCents
        : 0n;

  const refundIds: string[] = [];
  let refundedCents = 0n;

  if (excessDepositCents > 0n) {
    let remainingToRefund = excessDepositCents;
    for (const p of paymentBalances) {
      if (remainingToRefund <= 0n) break;
      if (p.refundable <= 0n) continue;
      const chunk = remainingToRefund <= p.refundable ? remainingToRefund : p.refundable;

      const refundRes = await executePolicyRefund(
        {
          tenantDb: deps.tenantDb,
          provider: deps.provider,
          persistJournalEntry: deps.persistJournalEntry,
        },
        {
          tenantId: event.tenant_id,
          paymentId: p.id,
          refundGrossCents: chunk,
          origin: 'policy',
          idempotencyKey: `policy_fee_refund:${feeId}:${p.id}`,
          reason: event.data.reason_code ?? event.data.reason ?? 'policy_fee_partial_retain',
          correlationId,
          appointmentId,
          occurredAt: now,
        },
      );
      refundIds.push(refundRes.refundId);
      if (!refundRes.alreadyRefunded && refundRes.refundState === 'settled') {
        refundedCents += refundRes.refundGrossCents;
      }
      remainingToRefund -= chunk;
    }
  }

  const retainedCents =
    totalDepositAvailable > refundedCents ? totalDepositAvailable - refundedCents : 0n;

  if (form === 'retain_deposit') {
    return {
      action: refundedCents > 0n ? 'retained_with_partial_refund' : 'retained_full_deposit',
      feeId,
      appointmentId,
      state,
      retainedCents,
      refundedCents,
      chargedCents: 0n,
      refundIds,
      feePaymentId: null,
    };
  }

  // form === 'retain_deposit_and_charge_card'
  const chargeNeededCents = feeCents > retainedCents ? feeCents - retainedCents : 0n;
  if (chargeNeededCents === 0n) {
    return {
      action: refundedCents > 0n ? 'retained_with_partial_refund' : 'retained_full_deposit',
      feeId,
      appointmentId,
      state,
      retainedCents,
      refundedCents,
      chargedCents: 0n,
      refundIds,
      feePaymentId: null,
    };
  }

  const chargeIdempotencyKey = `policy_fee_charge:${feeId}`;
  const existingFeeCharge = await deps.tenantDb
    .selectFrom('payments_payment')
    .select(['id', 'state', 'amount_cents'])
    .where('idempotency_key', '=', chargeIdempotencyKey)
    .executeTakeFirst();

  if (existingFeeCharge) {
    const isApproved = existingFeeCharge.state === 'approved';
    return {
      action: isApproved ? 'already_charged' : 'card_charge_refused',
      feeId,
      appointmentId,
      state,
      retainedCents,
      refundedCents,
      chargedCents: isApproved ? BigInt(existingFeeCharge.amount_cents) : 0n,
      refundIds,
      feePaymentId: String(existingFeeCharge.id),
    };
  }

  const fallbackConsumerId = paymentBalances.find((p) => p.consumerId !== null)?.consumerId ?? null;
  const consumerId = event.data.consumer_id ?? fallbackConsumerId;
  if (!consumerId) {
    return {
      action: 'skipped_no_consumer',
      feeId,
      appointmentId,
      state,
      retainedCents,
      refundedCents,
      chargedCents: 0n,
      refundIds,
      feePaymentId: null,
    };
  }

  const fallbackCardId = paymentBalances.find((p) => p.savedCardId !== null)?.savedCardId ?? null;
  const resolvedCard = await resolveUsableFeeCard(
    deps.platformDb,
    consumerId,
    event.data.saved_card_id,
    fallbackCardId,
    now,
  );

  if (resolvedCard.status !== 'usable') {
    return {
      action:
        resolvedCard.status === 'no_saved_card'
          ? 'skipped_no_saved_card'
          : 'skipped_no_fee_consent',
      feeId,
      appointmentId,
      state,
      retainedCents,
      refundedCents,
      chargedCents: 0n,
      refundIds,
      feePaymentId: null,
    };
  }

  const usableCard = resolvedCard.card;

  const pspRes = await deps.provider.createPayment({
    idempotencyKey: chargeIdempotencyKey,
    amountCents: money(chargeNeededCents),
    method: 'credit_card',
    cardToken: usableCard.pspCardToken,
    splits: [],
  });

  const pspFeeCents = pspRes.pspFeeCents ? extractMoneyCents(pspRes.pspFeeCents) : 0n;
  const netCents = chargeNeededCents > pspFeeCents ? chargeNeededCents - pspFeeCents : 0n;
  const paymentState =
    pspRes.status === 'approved' ? 'approved' : pspRes.status === 'refused' ? 'failed' : 'pending';
  const feePaymentId = generateId('pay');

  const persistJournal =
    deps.persistJournalEntry ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((trx: Transaction<any>, entry: ImmutableJournalEntry) => persistJournalEntry(trx, entry));

  await deps.tenantDb.transaction().execute(async (trx) => {
    const dup = await trx
      .selectFrom('payments_payment')
      .select(['id'])
      .where('idempotency_key', '=', chargeIdempotencyKey)
      .forUpdate()
      .executeTakeFirst();

    if (dup) {
      return;
    }

    await trx
      .insertInto('payments_payment')
      .values({
        id: feePaymentId,
        ...paymentAppointment(appointmentId),
        consumer_id: consumerId,
        saved_card_id: usableCard.cardId,
        kind: 'fee',
        method: 'card',
        state: paymentState,
        amount_cents: chargeNeededCents.toString(),
        psp_fee_cents: pspFeeCents.toString(),
        idempotency_key: chargeIdempotencyKey,
        psp_payment_ref: pspRes.pspPaymentRef,
        last_psp_event_at: now,
      })
      .execute();

    if (paymentState === 'approved' && netCents > 0n) {
      const businessPayee = await trx
        .selectFrom('payments_payee')
        .select(['id'])
        .where('level', '=', 'business')
        .where('state', '=', 'active')
        .limit(1)
        .executeTakeFirst();

      const businessPayeeId = businessPayee ? String(businessPayee.id) : null;

      if (businessPayeeId) {
        const splitId = generateId('spl');
        await trx
          .insertInto('payments_split')
          .values({
            id: splitId,
            payment_id: feePaymentId,
            fee_config_version_id: POLICY_FEE_CONFIG_ID,
            commission_version_id: null,
            net_cents: netCents.toString(),
          })
          .execute();

        await trx
          .insertInto('payments_split_part')
          .values({
            id: generateId('spp'),
            split_id: splitId,
            party: 'business',
            payee_id: businessPayeeId,
            amount_cents: netCents.toString(),
            status: 'settled',
          })
          .execute();
      }

      const journal = buildJournalEntry({
        kind: 'fee_settled',
        referenceId: feePaymentId,
        postings: [
          { accountCode: 'psp_receivable', amountCents: asJournalMoney(netCents) },
          {
            accountCode: 'merchant_payable',
            amountCents: asJournalMoney(-netCents),
            ...(businessPayeeId ? { payeeId: businessPayeeId } : {}),
          },
        ],
      });
      await persistJournal(trx, journal);

      await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
        event_id: randomUUID(),
        event_type: 'payments.payment.changed.v1',
        version: 1,
        tenant_id: event.tenant_id,
        occurred_at: now.toISOString(),
        actor: { id: 'payments-policy-fee', type: 'system' },
        correlation_id: correlationId,
        data: {
          payment_id: feePaymentId,
          appointment_id: appointmentId,
          kind: 'fee',
          state: 'approved',
          amount_cents: Number(chargeNeededCents),
          currency: 'BRL',
          fee_id: feeId,
        },
      });
    }
  });

  return {
    action: paymentState === 'approved' ? 'charged_saved_card' : 'card_charge_refused',
    feeId,
    appointmentId,
    state,
    retainedCents,
    refundedCents,
    chargedCents: paymentState === 'approved' ? chargeNeededCents : 0n,
    refundIds,
    feePaymentId,
  };
}

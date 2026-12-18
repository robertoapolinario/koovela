import { randomUUID } from 'node:crypto';
import type { SplitPart } from '@koovela/domain-split';
import { money, type Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import type { ImmutableJournalEntry } from '../ledger/journal.ts';
import { extractMoneyCents } from '../ledger/persist.ts';
import {
  generateRefundId,
  PAYMENTS_DOMAIN,
  PAYMENTS_EXCHANGE,
  settleRefundInTrx,
} from './settle.ts';
import { appointmentOf, forAppointment } from '../checkout/payment-appointment.ts';

export type PolicyRefundOrigin = 'policy' | 'dispute';

export class PolicyRefundNotFoundError extends Error {
  constructor(paymentId: string) {
    super(`Payment not found for policy refund: ${paymentId}`);
    this.name = 'PolicyRefundNotFoundError';
  }
}

export class PolicyRefundInvalidStateError extends Error {
  constructor(paymentId: string, state: string) {
    super(`Payment ${paymentId} is in state "${state}" and cannot be refunded`);
    this.name = 'PolicyRefundInvalidStateError';
  }
}

export class PolicyRefundExceedsRefundableError extends Error {
  constructor(paymentId: string, requested: bigint, refundable: bigint) {
    super(`Requested refund (${requested}) exceeds refundable balance (${refundable}) for payment ${paymentId}`);
    this.name = 'PolicyRefundExceedsRefundableError';
  }
}

export interface PolicyRefundDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly persistJournalEntry?:
    | ((
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        trx: Transaction<any>,
        entry: ImmutableJournalEntry,
      ) => Promise<string>)
    | undefined;
}

export interface ExecutePolicyRefundInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly refundGrossCents: Money | bigint;
  readonly origin: PolicyRefundOrigin;
  readonly idempotencyKey: string;
  readonly reason: string;
  readonly correlationId: string;
  readonly appointmentId?: string | null | undefined;
  readonly occurredAt?: Date | undefined;
}

export interface ExecutePolicyRefundResult {
  readonly refundId: string;
  readonly paymentId: string;
  readonly refundGrossCents: bigint;
  readonly pspRefundRef: string;
  readonly paymentState: 'approved' | 'refunded' | 'partially_refunded';
  readonly refundState: 'settled' | 'pending';
  readonly reversedParts: readonly SplitPart[];
  readonly journalId: string | null;
  readonly alreadyRefunded: boolean;
}

class PspRefundCallError extends Error {
  readonly originalError: unknown;
  readonly refundId: string;
  readonly appointmentId: string;

  constructor(originalError: unknown, refundId: string, appointmentId: string) {
    super(originalError instanceof Error ? originalError.message : String(originalError));
    this.name = 'PspRefundCallError';
    this.originalError = originalError;
    this.refundId = refundId;
    this.appointmentId = appointmentId;
  }
}

function normalizePaymentState(state: string | undefined): 'approved' | 'refunded' | 'partially_refunded' {
  if (state === 'partially_refunded' || state === 'refunded' || state === 'approved') {
    return state;
  }
  return 'refunded';
}

/**
 * Executes a policy-driven proportional refund (REQ-PAG-050, REQ-PAG-051, REQ-PAG-055, T041):
 * - Idempotent via `payments_refund.idempotency_key` (for both `settled` and `pending` refunds)
 * - Validates refundable balance under `payments_payment FOR UPDATE`
 * - Calls `provider.refundPayment`
 * - On PSP error, commits `payments_refund (state: 'failed')` and `payments.refund.failed.v1` outside the rolled-back tx
 * - On `pending`, persists `payments_refund (state: 'pending')` without settling ledger or payment state
 * - On `settled`, computes telescoping cumulative split reversal via shared `settleRefundInTrx` (`createPayoutDebt: false`)
 * - Records balanced `refund_settled` journal entry (`Σ postings === 0n`), never mutating balances directly
 * - Updates `payments_payment.state` (`refunded` / `partially_refunded`) and enqueues `payments.refund.succeeded.v1`
 */
export async function executePolicyRefund(
  deps: PolicyRefundDeps,
  input: ExecutePolicyRefundInput,
): Promise<ExecutePolicyRefundResult> {
  const refundGrossCents = extractMoneyCents(input.refundGrossCents);
  const now = input.occurredAt ?? new Date();

  if (refundGrossCents <= 0n) {
    throw new PolicyRefundExceedsRefundableError(input.paymentId, refundGrossCents, 0n);
  }

  const existingBefore = await deps.tenantDb
    .selectFrom('payments_refund')
    .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref'])
    .where('idempotency_key', '=', input.idempotencyKey)
    .executeTakeFirst();

  if (existingBefore && (existingBefore.state === 'settled' || existingBefore.state === 'pending')) {
    const paymentRow = await deps.tenantDb
      .selectFrom('payments_payment')
      .select(['state'])
      .where('id', '=', String(existingBefore.payment_id))
      .executeTakeFirst();

    return {
      refundId: String(existingBefore.id),
      paymentId: String(existingBefore.payment_id),
      refundGrossCents: BigInt(existingBefore.amount_cents),
      pspRefundRef: String(existingBefore.psp_refund_ref ?? ''),
      paymentState: normalizePaymentState(paymentRow ? String(paymentRow.state) : undefined),
      refundState: existingBefore.state === 'settled' ? 'settled' : 'pending',
      reversedParts: [],
      journalId: null,
      alreadyRefunded: true,
    };
  }

  try {
    return await deps.tenantDb.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('payments_refund')
        .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref'])
        .where('idempotency_key', '=', input.idempotencyKey)
        .forUpdate()
        .executeTakeFirst();

      if (existing && (existing.state === 'settled' || existing.state === 'pending')) {
        const paymentRow = await trx
          .selectFrom('payments_payment')
          .select(['state'])
          .where('id', '=', String(existing.payment_id))
          .executeTakeFirst();

        return {
          refundId: String(existing.id),
          paymentId: String(existing.payment_id),
          refundGrossCents: BigInt(existing.amount_cents),
          pspRefundRef: String(existing.psp_refund_ref ?? ''),
          paymentState: normalizePaymentState(paymentRow ? String(paymentRow.state) : undefined),
          refundState: existing.state === 'settled' ? 'settled' : 'pending',
          reversedParts: [],
          journalId: null,
          alreadyRefunded: true,
        };
      }

      const payment = await trx
        .selectFrom('payments_payment')
        .select(['id', 'appointment_id', 'appointment_ref', 'state', 'amount_cents', 'psp_payment_ref'])
        .where('id', '=', input.paymentId)
        .forUpdate()
        .executeTakeFirst();

      if (!payment) {
        throw new PolicyRefundNotFoundError(input.paymentId);
      }

      const currentState = String(payment.state);
      if (currentState !== 'approved' && currentState !== 'partially_refunded') {
        throw new PolicyRefundInvalidStateError(input.paymentId, currentState);
      }

      const settledRefundRows = await trx
        .selectFrom('payments_refund')
        .select(['id', 'amount_cents'])
        .where('payment_id', '=', input.paymentId)
        .where('state', '=', 'settled')
        .execute();

      let alreadySettledCents = 0n;
      const settledRefundIds: string[] = [];
      for (const row of settledRefundRows) {
        alreadySettledCents += BigInt(row.amount_cents);
        settledRefundIds.push(String(row.id));
      }

      const grossCents = BigInt(payment.amount_cents);
      const refundableCents = grossCents - alreadySettledCents;

      if (refundGrossCents > refundableCents) {
        throw new PolicyRefundExceedsRefundableError(input.paymentId, refundGrossCents, refundableCents);
      }

      const refundId = existing ? String(existing.id) : generateRefundId('ref');
      const pspPaymentRef = String(payment.psp_payment_ref ?? payment.id);
      const appointmentIdForEvent = input.appointmentId ?? appointmentOf(payment);

      let pspRes;
      try {
        pspRes = await deps.provider.refundPayment({
          idempotencyKey: input.idempotencyKey,
          pspPaymentRef,
          amountCents: money(refundGrossCents),
        });
      } catch (err) {
        throw new PspRefundCallError(err, refundId, appointmentIdForEvent);
      }

      const refundState: 'settled' | 'pending' = pspRes.status === 'refunded' ? 'settled' : 'pending';
      const storedReason = input.reason.slice(0, 255);

      if (!existing) {
        await trx
          .insertInto('payments_refund')
          .values({
            id: refundId,
            payment_id: input.paymentId,
            origin: input.origin,
            state: refundState,
            amount_cents: refundGrossCents.toString(),
            psp_refund_ref: pspRes.pspRefundRef,
            idempotency_key: input.idempotencyKey,
            reason: storedReason,
          })
          .execute();
      } else {
        await trx
          .updateTable('payments_refund')
          .set({
            state: refundState,
            psp_refund_ref: pspRes.pspRefundRef,
            reason: storedReason,
          })
          .where('id', '=', refundId)
          .execute();
      }

      if (refundState === 'pending') {
        return {
          refundId,
          paymentId: input.paymentId,
          refundGrossCents,
          pspRefundRef: pspRes.pspRefundRef,
          paymentState: normalizePaymentState(currentState),
          refundState: 'pending',
          reversedParts: [],
          journalId: null,
          alreadyRefunded: false,
        };
      }

      const settled = await settleRefundInTrx(trx, {
        tenantId: input.tenantId,
        refundId,
        paymentId: input.paymentId,
        appointmentId: appointmentIdForEvent,
        origin: input.origin,
        amountCents: refundGrossCents,
        grossCents,
        alreadySettledCents,
        settledRefundIds,
        pspRefundRef: pspRes.pspRefundRef,
        reason: input.reason,
        createPayoutDebt: false,
        occurredAt: now,
        correlationId: input.correlationId,
        actor: { id: 'payments-policy-refund', type: 'system' },
        ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
      });

      return {
        refundId,
        paymentId: input.paymentId,
        refundGrossCents,
        pspRefundRef: pspRes.pspRefundRef,
        paymentState: settled.nextPaymentState,
        refundState: 'settled',
        reversedParts: settled.reversedParts,
        journalId: settled.journalId,
        alreadyRefunded: false,
      };
    });
  } catch (err) {
    if (err instanceof PspRefundCallError) {
      await deps.tenantDb.transaction().execute(async (failTrx) => {
        const existingFailed = await failTrx
          .selectFrom('payments_refund')
          .select(['id'])
          .where('idempotency_key', '=', input.idempotencyKey)
          .executeTakeFirst();

        const failedRefundId = existingFailed ? String(existingFailed.id) : err.refundId;
        const storedReason = input.reason.slice(0, 255);

        if (!existingFailed) {
          await failTrx
            .insertInto('payments_refund')
            .values({
              id: failedRefundId,
              payment_id: input.paymentId,
              origin: input.origin,
              state: 'failed',
              amount_cents: refundGrossCents.toString(),
              psp_refund_ref: null,
              idempotency_key: input.idempotencyKey,
              reason: storedReason,
            })
            .execute();
        } else {
          await failTrx
            .updateTable('payments_refund')
            .set({ state: 'failed', reason: storedReason })
            .where('id', '=', failedRefundId)
            .execute();
        }

        await enqueue(failTrx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
          event_id: randomUUID(),
          event_type: 'payments.refund.failed.v1',
          version: 1,
          tenant_id: input.tenantId,
          occurred_at: now.toISOString(),
          actor: { id: 'payments-policy-refund', type: 'system' },
          correlation_id: input.correlationId,
          data: {
            refund_id: failedRefundId,
            payment_id: input.paymentId,
            appointment_id: err.appointmentId,
            origin: input.origin,
            amount_cents: Number(refundGrossCents),
            currency: 'BRL',
            psp_refund_ref: null,
            reason: input.reason,
          },
        });
      });

      throw err.originalError;
    }
    throw err;
  }
}

export interface RefundAppointmentOnCancelInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly reason: 'free_cancel' | 'business_cancel';
  readonly correlationId: string;
  readonly idempotencyPrefix?: string;
  readonly occurredAt?: Date;
}

/**
 * Refunds all approved/partially_refunded online payments for an appointment upon
 * free consumer cancellation or business cancellation (REQ-PAG-050, SC-006).
 */
export async function refundAppointmentDepositOnCancel(
  deps: PolicyRefundDeps,
  input: RefundAppointmentOnCancelInput,
): Promise<readonly ExecutePolicyRefundResult[]> {
  const payments = await deps.tenantDb
    .selectFrom('payments_payment')
    .select(['id', 'amount_cents'])
    .where(forAppointment(input.appointmentId))
    .where('state', 'in', ['approved', 'partially_refunded'])
    .orderBy('created_at', 'asc')
    .execute();

  const results: ExecutePolicyRefundResult[] = [];
  const prefix = input.idempotencyPrefix ?? `cancel_refund:${input.reason}:${input.appointmentId}`;

  for (const payment of payments) {
    const paymentId = String(payment.id);
    const settledRows = await deps.tenantDb
      .selectFrom('payments_refund')
      .select(['amount_cents'])
      .where('payment_id', '=', paymentId)
      .where('state', '=', 'settled')
      .execute();

    let settledCents = 0n;
    for (const row of settledRows) {
      settledCents += BigInt(row.amount_cents);
    }

    const refundableCents = BigInt(payment.amount_cents) - settledCents;
    if (refundableCents <= 0n) {
      continue;
    }

    const res = await executePolicyRefund(deps, {
      tenantId: input.tenantId,
      paymentId,
      refundGrossCents: refundableCents,
      origin: 'policy',
      idempotencyKey: `${prefix}:${paymentId}`,
      reason: input.reason,
      correlationId: input.correlationId,
      appointmentId: input.appointmentId,
      occurredAt: input.occurredAt,
    });
    results.push(res);
  }

  return results;
}

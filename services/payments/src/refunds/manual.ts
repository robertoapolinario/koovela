import { randomUUID } from 'node:crypto';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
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
  reconstructReversedPartsFromJournal,
  settleRefundInTrx,
  type ReversedSplitPartDto,
} from './settle.ts';
import { appointmentOf } from '../checkout/payment-appointment.ts';

export type { ReversedSplitPartDto };

const STEP_UP_MAX_AGE_SECONDS = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeUuid(raw: string | undefined, fallback?: string): string {
  if (typeof raw === 'string' && UUID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return fallback ?? randomUUID();
}

class PspManualRefundError extends Error {
  readonly originalError: unknown;
  readonly refundId: string;
  readonly appointmentId: string;

  constructor(originalError: unknown, refundId: string, appointmentId: string) {
    super(originalError instanceof Error ? originalError.message : String(originalError));
    this.name = 'PspManualRefundError';
    this.originalError = originalError;
    this.refundId = refundId;
    this.appointmentId = appointmentId;
  }
}

export interface ManualRefundActor {
  readonly id: string;
  readonly profile: 'owner' | 'finance_ops' | string;
  readonly authTime: number;
  readonly isSupportSession?: boolean | undefined;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export interface ManualRefundDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly now?: (() => Date) | undefined;
  readonly persistJournalEntry?:
    | ((
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        trx: Transaction<any>,
        entry: ImmutableJournalEntry,
      ) => Promise<string>)
    | undefined;
}

export interface ExecuteManualRefundInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly amountCents: Money | bigint;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly actor: ManualRefundActor;
}

export interface ManualRefundResult {
  readonly refund_id: string;
  readonly payment_id: string;
  readonly state: 'settled' | 'pending';
  readonly amount: {
    readonly amount_cents: ReturnType<typeof Number>;
    readonly currency: 'BRL';
  };
  readonly reason: string;
  readonly psp_refund_ref: string;
  readonly reversed_parts: readonly ReversedSplitPartDto[];
  readonly payout_debt_created: boolean;
  readonly already_refunded: boolean;
}

function assertIdempotencyMatches(
  existing: { readonly payment_id: unknown; readonly amount_cents: unknown },
  paymentId: string,
  amountCents: bigint,
): void {
  if (String(existing.payment_id) !== paymentId || BigInt(existing.amount_cents as string | number | bigint) !== amountCents) {
    throw new AppError('payments.idempotency_conflict', 409);
  }
}

/**
 * Executes a manual refund (US6, T044, REQ-PAG-052, REQ-PAG-053):
 * - Enforces RBAC (`owner` | `finance_ops`), blocks `support_session`, enforces MFA step-up (`actor.authTime <= 300s`).
 * - Rejects off-platform `on_site_*`, voided, zero-amount, non-refundable states, and amounts exceeding refundable balance (`422`).
 * - Idempotent via `payments_refund.idempotency_key`; detects `(payment_id, amount_cents)` conflict (`409`).
 * - Reverses split proportionally (telescoping); creates `payments_payout_debt` + `payee_payout_debt` posting for already-settled payee parts.
 * - Writes financial audit record (`@koovela/platform-audit`) and outbox event (`payments.refund.{succeeded,failed}.v1`).
 */
export async function executeManualRefund(
  deps: ManualRefundDeps,
  input: ExecuteManualRefundInput,
): Promise<ManualRefundResult> {
  const now = deps.now ? deps.now() : new Date();
  const nowSec = Math.floor(now.getTime() / 1000);

  if (input.actor.isSupportSession === true) {
    throw new AppError('authz.forbidden', 403);
  }
  if (input.actor.profile !== 'owner' && input.actor.profile !== 'finance_ops') {
    throw new AppError('authz.forbidden', 403);
  }
  if (
    typeof input.actor.authTime !== 'number' ||
    !Number.isFinite(input.actor.authTime) ||
    nowSec - input.actor.authTime > STEP_UP_MAX_AGE_SECONDS
  ) {
    throw new AppError('identity.step_up_required', 403);
  }

  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey) {
    throw new AppError('platform.validation', 422);
  }

  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500) {
    throw new AppError('platform.validation', 422);
  }

  const amountCents = extractMoneyCents(input.amountCents);
  if (amountCents <= 0n) {
    throw new AppError('platform.validation', 422);
  }

  const requestId = normalizeUuid(input.actor.requestId);
  const correlationId = normalizeUuid(input.actor.correlationId, requestId);

  const existingBefore = await deps.tenantDb
    .selectFrom('payments_refund')
    .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref', 'reason'])
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();

  if (existingBefore) {
    assertIdempotencyMatches(existingBefore, input.paymentId, amountCents);
    if (existingBefore.state === 'settled' || existingBefore.state === 'pending') {
      const reconstructed =
        existingBefore.state === 'settled'
          ? await reconstructReversedPartsFromJournal(deps.tenantDb, {
              refundId: String(existingBefore.id),
              paymentId: String(existingBefore.payment_id),
            })
          : { reversedParts: [], payoutDebtCreated: false };

      return {
        refund_id: String(existingBefore.id),
        payment_id: String(existingBefore.payment_id),
        state: existingBefore.state === 'settled' ? 'settled' : 'pending',
        amount: { amount_cents: Number(existingBefore.amount_cents), currency: 'BRL' },
        reason: String(existingBefore.reason ?? reason),
        psp_refund_ref: String(existingBefore.psp_refund_ref ?? ''),
        reversed_parts: reconstructed.reversedParts,
        payout_debt_created: reconstructed.payoutDebtCreated,
        already_refunded: true,
      };
    }
  }

  try {
    return await deps.tenantDb.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('payments_refund')
        .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref', 'reason'])
        .where('idempotency_key', '=', idempotencyKey)
        .forUpdate()
        .executeTakeFirst();

      if (existing) {
        assertIdempotencyMatches(existing, input.paymentId, amountCents);
        if (existing.state === 'settled' || existing.state === 'pending') {
          const reconstructed =
            existing.state === 'settled'
              ? await reconstructReversedPartsFromJournal(trx, {
                  refundId: String(existing.id),
                  paymentId: String(existing.payment_id),
                })
              : { reversedParts: [], payoutDebtCreated: false };

          return {
            refund_id: String(existing.id),
            payment_id: String(existing.payment_id),
            state: existing.state === 'settled' ? 'settled' : 'pending',
            amount: { amount_cents: Number(existing.amount_cents), currency: 'BRL' },
            reason: String(existing.reason ?? reason),
            psp_refund_ref: String(existing.psp_refund_ref ?? ''),
            reversed_parts: reconstructed.reversedParts,
            payout_debt_created: reconstructed.payoutDebtCreated,
            already_refunded: true,
          };
        }
      }

      const payment = await trx
        .selectFrom('payments_payment')
        .select([
          'id',
          'appointment_id',
          'appointment_ref',
          'method',
          'on_site_method',
          'state',
          'amount_cents',
          'psp_payment_ref',
          'voided_at',
        ])
        .where('id', '=', input.paymentId)
        .forUpdate()
        .executeTakeFirst();

      if (!payment) {
        throw new AppError('payments.not_found', 404);
      }

      const methodStr = String(payment.method ?? '');
      if (
        (payment.on_site_method !== null && payment.on_site_method !== undefined) ||
        methodStr.startsWith('on_site_') ||
        (payment.voided_at !== null && payment.voided_at !== undefined)
      ) {
        throw new AppError('payments.not_refundable', 422);
      }

      const grossCents = BigInt(payment.amount_cents);
      if (grossCents <= 0n) {
        throw new AppError('payments.not_refundable', 422);
      }

      const currentState = String(payment.state);
      if (currentState !== 'approved' && currentState !== 'partially_refunded') {
        throw new AppError('payments.not_refundable', 422);
      }

      const priorRefundRows = await trx
        .selectFrom('payments_refund')
        .select(['id', 'state', 'amount_cents'])
        .where('payment_id', '=', input.paymentId)
        .where('state', 'in', ['settled', 'pending'])
        .execute();

      let alreadySettledCents = 0n;
      let alreadyReservedCents = 0n;
      const settledRefundIds: string[] = [];
      for (const row of priorRefundRows) {
        const amt = BigInt(row.amount_cents);
        alreadyReservedCents += amt;
        if (row.state === 'settled') {
          alreadySettledCents += amt;
          settledRefundIds.push(String(row.id));
        }
      }

      const refundableCents = grossCents - alreadyReservedCents;
      if (amountCents > refundableCents) {
        throw new AppError('payments.refund_exceeds_refundable', 422);
      }

      const refundId = existing ? String(existing.id) : generateRefundId('ref');
      const pspPaymentRef = String(payment.psp_payment_ref ?? payment.id);
      const appointmentIdForEvent = appointmentOf(payment);

      let pspRes;
      try {
        pspRes = await deps.provider.refundPayment({
          idempotencyKey,
          pspPaymentRef,
          amountCents: money(amountCents),
        });
      } catch (err) {
        throw new PspManualRefundError(err, refundId, appointmentIdForEvent);
      }

      const refundState: 'settled' | 'pending' = pspRes.status === 'refunded' ? 'settled' : 'pending';
      const storedReason = reason.slice(0, 255);

      if (!existing) {
        await trx
          .insertInto('payments_refund')
          .values({
            id: refundId,
            payment_id: input.paymentId,
            origin: 'manual',
            state: refundState,
            amount_cents: amountCents.toString(),
            psp_refund_ref: pspRes.pspRefundRef,
            idempotency_key: idempotencyKey,
            actor_id: input.actor.id,
            reason: storedReason,
          })
          .execute();
      } else {
        await trx
          .updateTable('payments_refund')
          .set({
            state: refundState,
            psp_refund_ref: pspRes.pspRefundRef,
            actor_id: input.actor.id,
            reason: storedReason,
          })
          .where('id', '=', refundId)
          .execute();
      }

      if (refundState === 'pending') {
        await record(trx as never, PAYMENTS_DOMAIN, {
          category: 'financial',
          action: 'payments.refund.manual',
          result: 'allowed',
          actor: { id: input.actor.id, profile: input.actor.profile as AuditProfile },
          tenantId: input.tenantId,
          target: { type: 'payments_refund', id: refundId },
          justification: reason,
          ip: input.actor.ip,
          requestId,
          correlationId,
          idempotencyKey,
          occurredAt: now,
        });

        return {
          refund_id: refundId,
          payment_id: input.paymentId,
          state: 'pending',
          amount: { amount_cents: Number(amountCents), currency: 'BRL' },
          reason,
          psp_refund_ref: pspRes.pspRefundRef,
          reversed_parts: [],
          payout_debt_created: false,
          already_refunded: false,
        };
      }

      const settled = await settleRefundInTrx(trx, {
        tenantId: input.tenantId,
        refundId,
        paymentId: input.paymentId,
        appointmentId: appointmentIdForEvent,
        origin: 'manual',
        amountCents,
        grossCents,
        alreadySettledCents,
        settledRefundIds,
        pspRefundRef: pspRes.pspRefundRef,
        reason,
        createPayoutDebt: true,
        occurredAt: now,
        correlationId,
        actor: { id: input.actor.id, type: 'user' },
        ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
      });

      await record(trx as never, PAYMENTS_DOMAIN, {
        category: 'financial',
        action: 'payments.refund.manual',
        result: 'allowed',
        actor: { id: input.actor.id, profile: input.actor.profile as AuditProfile },
        tenantId: input.tenantId,
        target: { type: 'payments_refund', id: refundId },
        justification: reason,
        ip: input.actor.ip,
        requestId,
        correlationId,
        idempotencyKey,
        occurredAt: now,
      });

      return {
        refund_id: refundId,
        payment_id: input.paymentId,
        state: 'settled',
        amount: { amount_cents: Number(amountCents), currency: 'BRL' },
        reason,
        psp_refund_ref: pspRes.pspRefundRef,
        reversed_parts: settled.reversedParts
          .filter((p) => p.amountCents > 0n)
          .map((p) => ({
            party: p.party,
            payee_id: p.payeeId,
            amount_cents: Number(p.amountCents),
            status: p.status,
          })),
        payout_debt_created: settled.payoutDebtCreated,
        already_refunded: false,
      };
    });
  } catch (err) {
    if (err instanceof PspManualRefundError) {
      await deps.tenantDb.transaction().execute(async (failTrx) => {
        const existingFailed = await failTrx
          .selectFrom('payments_refund')
          .select(['id'])
          .where('idempotency_key', '=', idempotencyKey)
          .executeTakeFirst();

        const failedRefundId = existingFailed ? String(existingFailed.id) : err.refundId;
        const storedReason = reason.slice(0, 255);

        if (!existingFailed) {
          await failTrx
            .insertInto('payments_refund')
            .values({
              id: failedRefundId,
              payment_id: input.paymentId,
              origin: 'manual',
              state: 'failed',
              amount_cents: amountCents.toString(),
              psp_refund_ref: null,
              idempotency_key: idempotencyKey,
              actor_id: input.actor.id,
              reason: storedReason,
            })
            .execute();
        } else {
          await failTrx
            .updateTable('payments_refund')
            .set({ state: 'failed', actor_id: input.actor.id, reason: storedReason })
            .where('id', '=', failedRefundId)
            .execute();
        }

        await record(failTrx as never, PAYMENTS_DOMAIN, {
          category: 'financial',
          action: 'payments.refund.manual',
          result: 'allowed',
          actor: { id: input.actor.id, profile: input.actor.profile as AuditProfile },
          tenantId: input.tenantId,
          target: { type: 'payments_refund', id: failedRefundId },
          justification: reason,
          ip: input.actor.ip,
          requestId,
          correlationId,
          idempotencyKey: `${idempotencyKey}:psp_failed`,
          details: { outcome: 'psp_failed' },
          occurredAt: now,
        });

        await enqueue(failTrx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
          event_id: randomUUID(),
          event_type: 'payments.refund.failed.v1',
          version: 1,
          tenant_id: input.tenantId,
          occurred_at: now.toISOString(),
          actor: { id: input.actor.id, type: 'user' },
          correlation_id: correlationId,
          data: {
            refund_id: failedRefundId,
            payment_id: input.paymentId,
            appointment_id: err.appointmentId,
            origin: 'manual',
            amount_cents: Number(amountCents),
            currency: 'BRL',
            psp_refund_ref: null,
            reason,
          },
        });
      });

      throw err.originalError;
    }
    throw err;
  }
}

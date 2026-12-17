import { randomUUID } from 'node:crypto';
import {
  computeProportionalRefundSplit,
  type SplitPart,
  type SplitPartStatus,
  type SplitParty,
} from '@koovela/domain-split';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { money, type Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import {
  buildJournalEntry,
  type AccountCode,
  type ImmutableJournalEntry,
  type PostingInput,
} from '../ledger/journal.ts';
import { extractMoneyCents, persistJournalEntry } from '../ledger/persist.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';
const STEP_UP_MAX_AGE_SECONDS = 300;

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

function accountForSplitPart(part: SplitPart): AccountCode {
  switch (part.party) {
    case 'business':
      return 'merchant_payable';
    case 'koovela_take':
    case 'koovela_booking_fee':
    case 'koovela_idle_fee':
      return 'koovela_fee_revenue';
    case 'professional':
      return part.status === 'settled' ? 'professional_payable' : 'professional_pending';
  }
}

function isSettledPayeePart(part: SplitPart): boolean {
  return (
    (part.party === 'business' || part.party === 'professional') &&
    part.status === 'settled' &&
    Boolean(part.payeeId)
  );
}

function computeTelescopedPartReversals(
  originalParts: readonly SplitPart[],
  cumParts: readonly SplitPart[],
  alreadyReversedByBucket: ReadonlyMap<string, bigint>,
  alreadyReversedDebtByPayee: ReadonlyMap<string, bigint>,
  targetStepReversalCents: bigint,
): readonly SplitPart[] {
  const alreadyReversedPerPart: bigint[] = [];
  const remainingHeadroom: bigint[] = [];
  const bucketRemaining = new Map(alreadyReversedByBucket);
  const debtRemaining = new Map(alreadyReversedDebtByPayee);

  for (const part of originalParts) {
    let taken = 0n;
    if (isSettledPayeePart(part) && part.payeeId) {
      const debtAvail = debtRemaining.get(part.payeeId) ?? 0n;
      const fromDebt = debtAvail <= part.amountCents ? debtAvail : part.amountCents;
      debtRemaining.set(part.payeeId, debtAvail - fromDebt);
      taken += fromDebt;
    }

    if (taken < part.amountCents) {
      const key = `${accountForSplitPart(part)}:${part.payeeId ?? ''}`;
      const avail = bucketRemaining.get(key) ?? 0n;
      const need = part.amountCents - taken;
      const fromBucket = avail <= need ? avail : need;
      bucketRemaining.set(key, avail - fromBucket);
      taken += fromBucket;
    }

    alreadyReversedPerPart.push(taken);
    remainingHeadroom.push(part.amountCents - taken);
  }

  const deltas: bigint[] = [];
  let deltaSum = 0n;
  let needsRebalance = false;
  for (let i = 0; i < originalParts.length; i++) {
    const targetCum = cumParts[i]?.amountCents ?? 0n;
    const d = targetCum - alreadyReversedPerPart[i]!;
    if (d < 0n) {
      needsRebalance = true;
      deltas.push(0n);
    } else if (d > remainingHeadroom[i]!) {
      needsRebalance = true;
      deltas.push(remainingHeadroom[i]!);
      deltaSum += remainingHeadroom[i]!;
    } else {
      deltas.push(d);
      deltaSum += d;
    }
  }

  if (needsRebalance || deltaSum !== targetStepReversalCents) {
    let diff = targetStepReversalCents - deltaSum;
    if (diff > 0n) {
      for (let i = 0; i < originalParts.length && diff > 0n; i++) {
        const cap = remainingHeadroom[i]! - deltas[i]!;
        if (cap > 0n) {
          const add = diff <= cap ? diff : cap;
          deltas[i] = deltas[i]! + add;
          diff -= add;
        }
      }
    } else if (diff < 0n) {
      let excess = -diff;
      for (let i = originalParts.length - 1; i >= 0 && excess > 0n; i--) {
        if (deltas[i]! > 0n) {
          const sub = excess <= deltas[i]! ? excess : deltas[i]!;
          deltas[i] = deltas[i]! - sub;
          excess -= sub;
        }
      }
    }
  }

  return originalParts.map((part, idx) =>
    Object.freeze({
      ...part,
      amountCents: deltas[idx]!,
    }),
  );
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

export interface ReversedSplitPartDto {
  readonly party: SplitParty;
  readonly payee_id: string | null;
  readonly amount_cents: ReturnType<typeof Number>;
  readonly status: SplitPartStatus;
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

/**
 * Executes a manual refund (US6, T044, REQ-PAG-052, REQ-PAG-053):
 * - Enforces RBAC (`owner` | `finance_ops`), blocks `support_session`, enforces MFA step-up (`actor.authTime <= 300s`).
 * - Rejects off-platform `on_site_*`, voided, zero-amount, non-refundable states, and amounts exceeding refundable balance (`422`).
 * - Idempotent via `payments_refund.idempotency_key`.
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
  if (reason.length < 5) {
    throw new AppError('platform.validation', 422);
  }

  const amountCents = extractMoneyCents(input.amountCents);
  if (amountCents <= 0n) {
    throw new AppError('platform.validation', 422);
  }

  const existingBefore = await deps.tenantDb
    .selectFrom('payments_refund')
    .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref', 'reason'])
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();

  if (existingBefore && (existingBefore.state === 'settled' || existingBefore.state === 'pending')) {
    const existingDebts = await deps.tenantDb
      .selectFrom('payments_payout_debt')
      .select(['id'])
      .where('refund_id', '=', String(existingBefore.id))
      .execute();

    return {
      refund_id: String(existingBefore.id),
      payment_id: String(existingBefore.payment_id),
      state: existingBefore.state === 'settled' ? 'settled' : 'pending',
      amount: { amount_cents: Number(existingBefore.amount_cents), currency: 'BRL' },
      reason: String(existingBefore.reason ?? reason),
      psp_refund_ref: String(existingBefore.psp_refund_ref ?? ''),
      reversed_parts: [],
      payout_debt_created: existingDebts.length > 0,
      already_refunded: true,
    };
  }

  const persistJournal =
    deps.persistJournalEntry ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((trx: Transaction<any>, entry: ImmutableJournalEntry) => persistJournalEntry(trx, entry));

  try {
    return await deps.tenantDb.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('payments_refund')
        .select(['id', 'payment_id', 'state', 'amount_cents', 'psp_refund_ref', 'reason'])
        .where('idempotency_key', '=', idempotencyKey)
        .forUpdate()
        .executeTakeFirst();

      if (existing && (existing.state === 'settled' || existing.state === 'pending')) {
        const existingDebts = await trx
          .selectFrom('payments_payout_debt')
          .select(['id'])
          .where('refund_id', '=', String(existing.id))
          .execute();

        return {
          refund_id: String(existing.id),
          payment_id: String(existing.payment_id),
          state: existing.state === 'settled' ? 'settled' : 'pending',
          amount: { amount_cents: Number(existing.amount_cents), currency: 'BRL' },
          reason: String(existing.reason ?? reason),
          psp_refund_ref: String(existing.psp_refund_ref ?? ''),
          reversed_parts: [],
          payout_debt_created: existingDebts.length > 0,
          already_refunded: true,
        };
      }

      const payment = await trx
        .selectFrom('payments_payment')
        .select([
          'id',
          'appointment_id',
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

      const refundId = existing ? String(existing.id) : generateId('ref');
      const pspPaymentRef = String(payment.psp_payment_ref ?? payment.id);
      const appointmentIdForEvent = String(payment.appointment_id);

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
            reason,
          })
          .execute();
      } else {
        await trx
          .updateTable('payments_refund')
          .set({
            state: refundState,
            psp_refund_ref: pspRes.pspRefundRef,
            actor_id: input.actor.id,
            reason,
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
          requestId: input.actor.requestId,
          correlationId: input.actor.correlationId,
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

      const newTotalSettled = alreadySettledCents + amountCents;
      const nextPaymentState: 'refunded' | 'partially_refunded' =
        newTotalSettled >= grossCents ? 'refunded' : 'partially_refunded';

      await trx
        .updateTable('payments_payment')
        .set({
          state: nextPaymentState,
          last_psp_event_at: now,
          unknown_since: null,
        })
        .where('id', '=', input.paymentId)
        .execute();

      const splitRow = await trx
        .selectFrom('payments_split')
        .select(['id', 'net_cents'])
        .where('payment_id', '=', input.paymentId)
        .executeTakeFirst();

      let reversedParts: readonly SplitPart[] = [];
      let payoutDebtCreated = false;

      if (splitRow && BigInt(splitRow.net_cents) > 0n) {
        const partRows = await trx
          .selectFrom('payments_split_part')
          .select(['party', 'payee_id', 'amount_cents', 'status'])
          .where('split_id', '=', String(splitRow.id))
          .orderBy('id', 'asc')
          .execute();

        const originalParts: SplitPart[] = partRows.map((row) => ({
          party: String(row.party) as SplitParty,
          payeeId: row.payee_id ? String(row.payee_id) : null,
          amountCents: BigInt(row.amount_cents),
          status: String(row.status) as SplitPartStatus,
        }));

        let actualAlreadyReversedNet = 0n;
        const alreadyReversedByBucket = new Map<string, bigint>();
        const alreadyReversedDebtByPayee = new Map<string, bigint>();

        if (settledRefundIds.length > 0) {
          const priorJournals = await trx
            .selectFrom('payments_journal')
            .select(['id'])
            .where('kind', '=', 'refund_settled')
            .where('reference_id', 'in', settledRefundIds)
            .execute();

          const priorJournalIds = priorJournals.map((j) => String(j.id));
          if (priorJournalIds.length > 0) {
            const priorPostings = await trx
              .selectFrom('payments_posting')
              .select(['account_code', 'payee_id', 'amount_cents'])
              .where('journal_id', 'in', priorJournalIds)
              .execute();

            for (const posting of priorPostings) {
              const account = String(posting.account_code);
              const amt = BigInt(posting.amount_cents);
              const payeeId = posting.payee_id ? String(posting.payee_id) : '';
              if (account === 'psp_receivable') {
                actualAlreadyReversedNet += -amt;
              } else if (account === 'payee_payout_debt' && payeeId) {
                alreadyReversedDebtByPayee.set(
                  payeeId,
                  (alreadyReversedDebtByPayee.get(payeeId) ?? 0n) + amt,
                );
              } else {
                const key = `${account}:${payeeId}`;
                alreadyReversedByBucket.set(key, (alreadyReversedByBucket.get(key) ?? 0n) + amt);
              }
            }
          }
        }

        const totalNet = BigInt(splitRow.net_cents);
        const targetCumNet =
          newTotalSettled >= grossCents
            ? totalNet
            : (newTotalSettled * totalNet) / grossCents;
        const splitReversalCents =
          targetCumNet > actualAlreadyReversedNet ? targetCumNet - actualAlreadyReversedNet : 0n;

        if (splitReversalCents > 0n && originalParts.length > 0) {
          const cumParts = computeProportionalRefundSplit(originalParts, targetCumNet);
          reversedParts = computeTelescopedPartReversals(
            originalParts,
            cumParts,
            alreadyReversedByBucket,
            alreadyReversedDebtByPayee,
            splitReversalCents,
          );

          const postings: PostingInput[] = [
            {
              accountCode: 'psp_receivable',
              amountCents: asJournalMoney(-splitReversalCents),
            },
          ];

          for (const part of reversedParts) {
            if (part.amountCents <= 0n) continue;

            if (isSettledPayeePart(part) && part.payeeId) {
              postings.push({
                accountCode: 'payee_payout_debt',
                amountCents: asJournalMoney(part.amountCents),
                payeeId: part.payeeId,
              });

              await trx
                .insertInto('payments_payout_debt')
                .values({
                  id: generateId('pdt'),
                  payee_id: part.payeeId,
                  refund_id: refundId,
                  amount_cents: part.amountCents.toString(),
                  remaining_cents: part.amountCents.toString(),
                })
                .execute();
              payoutDebtCreated = true;
            } else {
              postings.push({
                accountCode: accountForSplitPart(part),
                amountCents: asJournalMoney(part.amountCents),
                ...(part.payeeId ? { payeeId: part.payeeId } : {}),
              });
            }
          }

          const entry = buildJournalEntry({
            kind: 'refund_settled',
            referenceId: refundId,
            postings,
          });
          await persistJournal(trx, entry);
        }
      } else {
        const entry = buildJournalEntry({
          kind: 'refund_settled',
          referenceId: refundId,
          postings: [
            { accountCode: 'refund_payable', amountCents: asJournalMoney(amountCents) },
            { accountCode: 'psp_receivable', amountCents: asJournalMoney(-amountCents) },
          ],
        });
        await persistJournal(trx, entry);
      }

      await record(trx as never, PAYMENTS_DOMAIN, {
        category: 'financial',
        action: 'payments.refund.manual',
        result: 'allowed',
        actor: { id: input.actor.id, profile: input.actor.profile as AuditProfile },
        tenantId: input.tenantId,
        target: { type: 'payments_refund', id: refundId },
        justification: reason,
        ip: input.actor.ip,
        requestId: input.actor.requestId,
        correlationId: input.actor.correlationId,
        idempotencyKey,
        occurredAt: now,
      });

      await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
        event_id: randomUUID(),
        event_type: 'payments.refund.succeeded.v1',
        version: 1,
        tenant_id: input.tenantId,
        occurred_at: now.toISOString(),
        actor: { id: input.actor.id, type: 'user' },
        correlation_id: input.actor.correlationId,
        data: {
          refund_id: refundId,
          payment_id: input.paymentId,
          appointment_id: appointmentIdForEvent,
          origin: 'manual',
          amount_cents: Number(amountCents),
          currency: 'BRL',
          psp_refund_ref: pspRes.pspRefundRef,
        },
      });

      return {
        refund_id: refundId,
        payment_id: input.paymentId,
        state: 'settled',
        amount: { amount_cents: Number(amountCents), currency: 'BRL' },
        reason,
        psp_refund_ref: pspRes.pspRefundRef,
        reversed_parts: reversedParts
          .filter((p) => p.amountCents > 0n)
          .map((p) => ({
            party: p.party,
            payee_id: p.payeeId,
            amount_cents: Number(p.amountCents),
            status: p.status,
          })),
        payout_debt_created: payoutDebtCreated,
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
              reason,
            })
            .execute();
        } else {
          await failTrx
            .updateTable('payments_refund')
            .set({ state: 'failed', actor_id: input.actor.id, reason })
            .where('id', '=', failedRefundId)
            .execute();
        }

        await enqueue(failTrx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
          event_id: randomUUID(),
          event_type: 'payments.refund.failed.v1',
          version: 1,
          tenant_id: input.tenantId,
          occurred_at: now.toISOString(),
          actor: { id: input.actor.id, type: 'user' },
          correlation_id: input.actor.correlationId,
          data: {
            refund_id: failedRefundId,
            payment_id: input.paymentId,
            appointment_id: err.appointmentId,
            origin: 'manual',
            amount_cents: Number(amountCents),
          },
        });
      });

      throw err.originalError;
    }
    throw err;
  }
}

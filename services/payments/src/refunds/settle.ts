import { randomUUID } from 'node:crypto';
import {
  computeProportionalRefundSplit,
  type SplitPart,
  type SplitPartStatus,
  type SplitParty,
} from '@koovela/domain-split';
import type { Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely, Transaction } from 'kysely';
import {
  buildJournalEntry,
  type AccountCode,
  type ImmutableJournalEntry,
  type PostingInput,
} from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';
import { appointmentOf } from '../checkout/payment-appointment.ts';

export const PAYMENTS_DOMAIN = 'payments';
export const PAYMENTS_EXCHANGE = 'payments.events';

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

export function generateRefundId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (never triggers audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export function accountForSplitPart(part: SplitPart): AccountCode {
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

export function isSettledPayeePart(part: SplitPart): boolean {
  return (
    (part.party === 'business' || part.party === 'professional') &&
    part.status === 'settled' &&
    Boolean(part.payeeId)
  );
}

export function computeTelescopedPartReversals(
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

export interface ReversedSplitPartDto {
  readonly party: SplitParty;
  readonly payee_id: string | null;
  readonly amount_cents: ReturnType<typeof Number>;
  readonly status: SplitPartStatus;
}

export async function reconstructReversedPartsFromJournal(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Kysely<any>,
  params: { readonly refundId: string; readonly paymentId: string },
): Promise<{
  readonly reversedParts: ReversedSplitPartDto[];
  readonly payoutDebtCreated: boolean;
}> {
  const existingDebts = await trx
    .selectFrom('payments_payout_debt')
    .select(['id'])
    .where('refund_id', '=', params.refundId)
    .execute();
  const payoutDebtCreated = existingDebts.length > 0;

  const journal = await trx
    .selectFrom('payments_journal')
    .select(['id'])
    .where('kind', '=', 'refund_settled')
    .where('reference_id', '=', params.refundId)
    .executeTakeFirst();

  if (!journal) {
    return { reversedParts: [], payoutDebtCreated };
  }

  const splitRow = await trx
    .selectFrom('payments_split')
    .select(['id'])
    .where('payment_id', '=', params.paymentId)
    .executeTakeFirst();

  if (!splitRow) {
    return { reversedParts: [], payoutDebtCreated };
  }

  const partRows = await trx
    .selectFrom('payments_split_part')
    .select(['party', 'payee_id', 'amount_cents', 'status'])
    .where('split_id', '=', String(splitRow.id))
    .orderBy('id', 'asc')
    .execute();

  if (partRows.length === 0) {
    return { reversedParts: [], payoutDebtCreated };
  }

  const postings = await trx
    .selectFrom('payments_posting')
    .select(['account_code', 'payee_id', 'amount_cents'])
    .where('journal_id', '=', String(journal.id))
    .execute();

  const debtRemaining = new Map<string, bigint>();
  const bucketRemaining = new Map<string, bigint>();

  for (const posting of postings) {
    const account = String(posting.account_code);
    const amt = BigInt(posting.amount_cents);
    if (account === 'psp_receivable' || amt <= 0n) continue;
    const payeeId = posting.payee_id ? String(posting.payee_id) : '';
    if (account === 'payee_payout_debt' && payeeId) {
      debtRemaining.set(payeeId, (debtRemaining.get(payeeId) ?? 0n) + amt);
    } else {
      const key = `${account}:${payeeId}`;
      bucketRemaining.set(key, (bucketRemaining.get(key) ?? 0n) + amt);
    }
  }

  const reversedParts: ReversedSplitPartDto[] = [];
  for (const row of partRows) {
    const part: SplitPart = {
      party: String(row.party) as SplitParty,
      payeeId: row.payee_id ? String(row.payee_id) : null,
      amountCents: BigInt(row.amount_cents),
      status: String(row.status) as SplitPartStatus,
    };

    let taken = 0n;
    if (isSettledPayeePart(part) && part.payeeId) {
      const debtAvail = debtRemaining.get(part.payeeId) ?? 0n;
      if (debtAvail > 0n) {
        taken = debtAvail <= part.amountCents ? debtAvail : part.amountCents;
        debtRemaining.set(part.payeeId, debtAvail - taken);
      }
    }

    if (taken === 0n) {
      const key = `${accountForSplitPart(part)}:${part.payeeId ?? ''}`;
      const avail = bucketRemaining.get(key) ?? 0n;
      if (avail > 0n) {
        taken = avail <= part.amountCents ? avail : part.amountCents;
        bucketRemaining.set(key, avail - taken);
      }
    }

    if (taken > 0n) {
      reversedParts.push({
        party: part.party,
        payee_id: part.payeeId,
        amount_cents: Number(taken),
        status: part.status,
      });
    }
  }

  return { reversedParts, payoutDebtCreated };
}

export interface SettleRefundInTrxInput {
  readonly tenantId: string;
  readonly refundId: string;
  readonly paymentId: string;
  readonly appointmentId: string;
  readonly origin: string;
  readonly amountCents: bigint;
  readonly grossCents: bigint;
  readonly alreadySettledCents: bigint;
  readonly settledRefundIds: readonly string[];
  readonly pspRefundRef: string;
  readonly reason: string;
  readonly createPayoutDebt: boolean;
  readonly occurredAt: Date;
  readonly correlationId: string;
  readonly actor: { readonly id: string; readonly type: 'user' | 'system' };
  readonly persistJournalEntry?:
    | ((
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        trx: Transaction<any>,
        entry: ImmutableJournalEntry,
      ) => Promise<string>)
    | undefined;
}

export interface SettleRefundInTrxResult {
  readonly nextPaymentState: 'refunded' | 'partially_refunded';
  readonly reversedParts: readonly SplitPart[];
  readonly payoutDebtCreated: boolean;
  readonly journalId: string | null;
}

/**
 * Shared refund settlement helper for synchronous `manual.ts`, `policy-refund.ts`,
 * and asynchronous `refund.settled` webhook settlement (REQ-PAG-051/052/053/055).
 * Caller must hold `FOR UPDATE` lock on `payments_payment` inside `trx`.
 */
export async function settleRefundInTrx(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any>,
  input: SettleRefundInTrxInput,
): Promise<SettleRefundInTrxResult> {
  const persistJournal =
    input.persistJournalEntry ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((t: Transaction<any>, entry: ImmutableJournalEntry) => persistJournalEntry(t, entry));

  const newTotalSettled = input.alreadySettledCents + input.amountCents;
  const nextPaymentState: 'refunded' | 'partially_refunded' =
    newTotalSettled >= input.grossCents ? 'refunded' : 'partially_refunded';

  await trx
    .updateTable('payments_payment')
    .set({
      state: nextPaymentState,
      last_psp_event_at: input.occurredAt,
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
  let journalId: string | null = null;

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

    if (input.settledRefundIds.length > 0) {
      const priorJournals = await trx
        .selectFrom('payments_journal')
        .select(['id'])
        .where('kind', '=', 'refund_settled')
        .where('reference_id', 'in', [...input.settledRefundIds])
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
      newTotalSettled >= input.grossCents
        ? totalNet
        : (newTotalSettled * totalNet) / input.grossCents;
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

        if (input.createPayoutDebt && isSettledPayeePart(part) && part.payeeId) {
          postings.push({
            accountCode: 'payee_payout_debt',
            amountCents: asJournalMoney(part.amountCents),
            payeeId: part.payeeId,
          });

          await trx
            .insertInto('payments_payout_debt')
            .values({
              id: generateRefundId('pdt'),
              payee_id: part.payeeId,
              refund_id: input.refundId,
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
        referenceId: input.refundId,
        postings,
      });
      journalId = await persistJournal(trx, entry);
    }
  } else if (input.amountCents > 0n) {
    const entry = buildJournalEntry({
      kind: 'refund_settled',
      referenceId: input.refundId,
      postings: [
        { accountCode: 'refund_payable', amountCents: asJournalMoney(input.amountCents) },
        { accountCode: 'psp_receivable', amountCents: asJournalMoney(-input.amountCents) },
      ],
    });
    journalId = await persistJournal(trx, entry);
  }

  await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
    event_id: randomUUID(),
    event_type: 'payments.refund.succeeded.v1',
    version: 1,
    tenant_id: input.tenantId,
    occurred_at: input.occurredAt.toISOString(),
    actor: input.actor,
    correlation_id: input.correlationId,
    data: {
      refund_id: input.refundId,
      payment_id: input.paymentId,
      appointment_id: input.appointmentId,
      origin: input.origin,
      amount_cents: Number(input.amountCents),
      currency: 'BRL',
      psp_refund_ref: input.pspRefundRef,
      reason: input.reason,
    },
  });

  return {
    nextPaymentState,
    reversedParts,
    payoutDebtCreated,
    journalId,
  };
}

export type RefundWebhookEventType = 'refund.settled' | 'refund.failed';

export interface HandleRefundWebhookDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly persistJournalEntry?:
    | ((
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        trx: Transaction<any>,
        entry: ImmutableJournalEntry,
      ) => Promise<string>)
    | undefined;
}

export interface HandleRefundWebhookInput {
  readonly tenantId: string;
  readonly eventType: RefundWebhookEventType;
  readonly occurredAt: Date;
  readonly correlationId: string;
  readonly payload: Record<string, unknown>;
}

export interface HandleRefundWebhookResult {
  readonly outcome: 'settled' | 'failed' | 'already_processed' | 'not_found';
  readonly refundId?: string;
  readonly paymentId?: string;
}

function readStrOpt(payload: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const v = payload[key];
    if (typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return null;
}

/**
 * Handles asynchronous PSP refund webhooks (`refund.settled`, `refund.failed`) for
 * previously initiated `pending` refunds without inserting duplicate audit records.
 */
export async function handleRefundWebhookEvent(
  deps: HandleRefundWebhookDeps,
  input: HandleRefundWebhookInput,
): Promise<HandleRefundWebhookResult> {
  const refundIdArg = readStrOpt(input.payload, 'refundId', 'refund_id');
  const pspRefundRefArg = readStrOpt(input.payload, 'pspRefundRef', 'psp_refund_ref');
  const reasonArg = readStrOpt(input.payload, 'reason');

  if (!refundIdArg && !pspRefundRefArg) {
    return { outcome: 'not_found' };
  }

  return deps.tenantDb.transaction().execute(async (trx) => {
    let refQuery = trx
      .selectFrom('payments_refund')
      .select(['id', 'payment_id', 'origin', 'state', 'amount_cents', 'psp_refund_ref', 'reason']);
    if (refundIdArg) {
      refQuery = refQuery.where('id', '=', refundIdArg);
    } else if (pspRefundRefArg) {
      refQuery = refQuery.where('psp_refund_ref', '=', pspRefundRefArg);
    }

    const refundRow = await refQuery.forUpdate().executeTakeFirst();
    if (!refundRow) {
      return { outcome: 'not_found' };
    }

    const refundId = String(refundRow.id);
    const paymentId = String(refundRow.payment_id);
    const currentState = String(refundRow.state);
    const resolvedPspRef = pspRefundRefArg ?? (refundRow.psp_refund_ref ? String(refundRow.psp_refund_ref) : null);

    if (input.eventType === 'refund.settled') {
      if (currentState === 'settled') {
        return { outcome: 'already_processed', refundId, paymentId };
      }

      const payment = await trx
        .selectFrom('payments_payment')
        .select(['id', 'appointment_id', 'appointment_ref', 'amount_cents'])
        .where('id', '=', paymentId)
        .forUpdate()
        .executeTakeFirst();

      if (!payment) {
        return { outcome: 'not_found', refundId, paymentId };
      }

      const priorSettledRows = await trx
        .selectFrom('payments_refund')
        .select(['id', 'amount_cents'])
        .where('payment_id', '=', paymentId)
        .where('state', '=', 'settled')
        .where('id', '!=', refundId)
        .execute();

      let alreadySettledCents = 0n;
      const settledRefundIds: string[] = [];
      for (const row of priorSettledRows) {
        alreadySettledCents += BigInt(row.amount_cents);
        settledRefundIds.push(String(row.id));
      }

      await trx
        .updateTable('payments_refund')
        .set({
          state: 'settled',
          ...(resolvedPspRef ? { psp_refund_ref: resolvedPspRef } : {}),
        })
        .where('id', '=', refundId)
        .execute();

      const origin = String(refundRow.origin);
      await settleRefundInTrx(trx, {
        tenantId: input.tenantId,
        refundId,
        paymentId,
        appointmentId: appointmentOf(payment),
        origin,
        amountCents: BigInt(refundRow.amount_cents),
        grossCents: BigInt(payment.amount_cents),
        alreadySettledCents,
        settledRefundIds,
        pspRefundRef: resolvedPspRef ?? '',
        reason: String(refundRow.reason ?? reasonArg ?? ''),
        createPayoutDebt: origin === 'manual',
        occurredAt: input.occurredAt,
        correlationId: input.correlationId,
        actor: { id: 'psp-webhook', type: 'system' },
        ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
      });

      return { outcome: 'settled', refundId, paymentId };
    }

    // refund.failed
    if (currentState === 'settled' || currentState === 'failed') {
      return { outcome: 'already_processed', refundId, paymentId };
    }

    const payment = await trx
      .selectFrom('payments_payment')
      .select(['id', 'appointment_id', 'appointment_ref'])
      .where('id', '=', paymentId)
      .executeTakeFirst();

    await trx
      .updateTable('payments_refund')
      .set({
        state: 'failed',
        ...(resolvedPspRef ? { psp_refund_ref: resolvedPspRef } : {}),
      })
      .where('id', '=', refundId)
      .execute();

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.refund.failed.v1',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: input.occurredAt.toISOString(),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        refund_id: refundId,
        payment_id: paymentId,
        appointment_id: payment ? appointmentOf(payment) : null,
        origin: String(refundRow.origin),
        amount_cents: Number(refundRow.amount_cents),
        currency: 'BRL',
        psp_refund_ref: resolvedPspRef,
        reason: reasonArg ?? (refundRow.reason ? String(refundRow.reason) : 'psp_refund_failed'),
      },
    });

    return { outcome: 'failed', refundId, paymentId };
  });
}

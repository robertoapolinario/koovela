import { randomUUID } from 'node:crypto';
import { money, type Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import { buildJournalEntry, type ImmutableJournalEntry } from '../ledger/journal.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7.
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

async function defaultPersistJournalEntry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any>,
  entry: ImmutableJournalEntry,
): Promise<string> {
  const journalId = generateId('jrn');
  await trx
    .insertInto('payments_journal')
    .values({
      id: journalId,
      kind: entry.kind,
      reference_id: entry.referenceId,
    })
    .execute();

  for (const posting of entry.postings) {
    const cents = posting.amountCents as unknown as bigint;
    await trx
      .insertInto('payments_posting')
      .values({
        id: generateId('pst'),
        journal_id: journalId,
        account_code: posting.accountCode,
        payee_id: posting.payeeId ?? null,
        amount_cents: cents.toString(),
      })
      .execute();
  }

  return journalId;
}

export interface LatePaymentDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly persistJournalEntry?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trx: Transaction<any>,
    entry: ImmutableJournalEntry,
  ) => Promise<string>;
}

export interface HandleLatePaymentInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly appointmentId?: string;
  readonly pspPaymentRef: string;
  readonly amountCents: bigint;
  readonly correlationId: string;
  readonly reason?: string;
  readonly occurredAt?: Date;
}

export interface HandleLatePaymentResult {
  readonly refundId: string;
  readonly pspRefundRef: string;
  readonly alreadyRefunded: boolean;
}

/**
 * Auto-refunds a payment that arrived after the appointment was already EXPIRADO (REQ-PAG-023, T029).
 * Uses deterministic idempotency key `late_refund:${paymentId}`, records `payments_refund (origin = 'expiry')`,
 * posts a balanced double-entry journal entry, and enqueues `payments.refund.succeeded.v1`.
 */
export async function handleLatePayment(
  deps: LatePaymentDeps,
  input: HandleLatePaymentInput,
): Promise<HandleLatePaymentResult> {
  const idempotencyKey = `late_refund:${input.paymentId}`;
  const now = input.occurredAt ?? new Date();

  const existingBefore = await deps.tenantDb
    .selectFrom('payments_refund')
    .select(['id', 'psp_refund_ref'])
    .where('idempotency_key', '=', idempotencyKey)
    .executeTakeFirst();

  if (existingBefore) {
    return {
      refundId: String(existingBefore.id),
      pspRefundRef: String(existingBefore.psp_refund_ref ?? ''),
      alreadyRefunded: true,
    };
  }

  const pspRes = await deps.provider.refundPayment({
    idempotencyKey,
    pspPaymentRef: input.pspPaymentRef,
    amountCents: money(input.amountCents),
  });

  const persistJournal = deps.persistJournalEntry ?? defaultPersistJournalEntry;

  return deps.tenantDb.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('payments_refund')
      .select(['id', 'psp_refund_ref'])
      .where('idempotency_key', '=', idempotencyKey)
      .forUpdate()
      .executeTakeFirst();

    if (existing) {
      return {
        refundId: String(existing.id),
        pspRefundRef: String(existing.psp_refund_ref ?? pspRes.pspRefundRef),
        alreadyRefunded: true,
      };
    }

    const refundId = generateId('ref');
    const refundState = pspRes.status === 'refunded' ? 'settled' : 'pending';

    await trx
      .insertInto('payments_refund')
      .values({
        id: refundId,
        payment_id: input.paymentId,
        origin: 'expiry',
        state: refundState,
        amount_cents: input.amountCents.toString(),
        psp_refund_ref: pspRes.pspRefundRef,
        idempotency_key: idempotencyKey,
        reason: input.reason ?? 'appointment_expired',
      })
      .execute();

    await trx
      .updateTable('payments_payment')
      .set({
        state: 'refunded',
        last_psp_event_at: now,
        unknown_since: null,
      })
      .where('id', '=', input.paymentId)
      .execute();

    if (input.amountCents > 0n) {
      const entry = buildJournalEntry({
        kind: 'refund_settled',
        referenceId: refundId,
        postings: [
          { accountCode: 'refund_payable', amountCents: asJournalMoney(input.amountCents) },
          { accountCode: 'psp_receivable', amountCents: asJournalMoney(-input.amountCents) },
        ],
      });
      await persistJournal(trx, entry);
    }

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.refund.succeeded.v1',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: now.toISOString(),
      actor: { id: 'payments-late-refund', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        refund_id: refundId,
        payment_id: input.paymentId,
        appointment_id: input.appointmentId ?? null,
        origin: 'expiry',
        amount_cents: Number(input.amountCents),
        currency: 'BRL',
        psp_refund_ref: pspRes.pspRefundRef,
      },
    });

    return {
      refundId,
      pspRefundRef: pspRes.pspRefundRef,
      alreadyRefunded: false,
    };
  });
}

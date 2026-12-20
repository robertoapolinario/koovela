import { randomUUID } from 'node:crypto';
import { money, type Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import { creditPackageForPayment } from '../balances/credit-on-payment.ts';
import { buildJournalEntry, type ImmutableJournalEntry } from '../ledger/journal.ts';
import { handleLatePayment } from './late-payment.ts';
import { confirmDurationMs, splitFailuresTotal } from '../metrics.ts';
import { appointmentOf } from './payment-appointment.ts';
import { loadPaymentSplitContext, type SplitContextInput } from './split-context.ts';

export type { SplitContextInput };

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

const TERMINAL_OR_APPROVED_STATES = new Set([
  'approved',
  'refunded',
  'partially_refunded',
  'expired',
  'voided',
  'charged_back',
]);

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

export interface BuildSplitContractInput extends SplitContextInput {
  readonly paymentId: string;
  readonly grossCents: Money;
  readonly pspFeeCents: Money;
}

export interface BuildSplitContractResult {
  readonly splitId: string | null;
  readonly parts: readonly unknown[];
  readonly zeroAmount: boolean;
}

export interface OnApprovedDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly isAppointmentExpired?: (appointmentId: string) => Promise<boolean>;
  readonly buildAndPersistSplit?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trx: Transaction<any>,
    input: BuildSplitContractInput,
  ) => Promise<BuildSplitContractResult>;
  readonly persistJournalEntry?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trx: Transaction<any>,
    entry: ImmutableJournalEntry,
  ) => Promise<string>;
  readonly creditPackageForPayment?: typeof creditPackageForPayment | undefined;
}

export interface HandlePaymentApprovedInput {
  readonly tenantId: string;
  readonly paymentId?: string;
  readonly pspPaymentRef?: string;
  readonly pspFeeCents?: bigint;
  readonly occurredAt: Date;
  readonly correlationId: string;
  readonly splitInput?: SplitContextInput;
}

export interface HandlePaymentApprovedResult {
  readonly outcome: 'approved' | 'late_refunded' | 'ignored_out_of_order' | 'not_found';
  readonly paymentId?: string;
}

const PAYMENT_REQUEST_KINDS = new Set(['remainder', 'difference']);

function isMissingTableErr(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_DB_ERROR';
}

/**
 * Marks a linked `payments_payment_request` as `paid` atomically once its payment is approved
 * (sync card approval, async Pix webhook, or `unknown` reconciliation). Safely ignores missing
 * table errors for legacy test schemas without migration `0009`.
 */
export async function markPaymentRequestPaidForPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbOrTrx: Kysely<any>,
  paymentId: string,
  paidAt: Date,
): Promise<void> {
  try {
    await dbOrTrx
      .updateTable('payments_payment_request')
      .set({ state: 'paid', paid_at: paidAt })
      .where('payment_id', '=', paymentId)
      .where('state', '=', 'pending')
      .execute();
  } catch (err) {
    if (!isMissingTableErr(err)) throw err;
  }
}

/**
 * Handles payment approval (from webhook, synchronous card approval, or unknown-state reconciliation).
 * - Locks `payments_payment FOR UPDATE`.
 * - Enforces out-of-order guard (`last_psp_event_at`, never regresses `refunded`/`expired`/`voided`).
 * - If appointment is already `EXPIRADO`, delegates to `handleLatePayment` (REQ-PAG-023).
 * - Otherwise transitions to `approved`, persists `psp_fee_cents`, computes/persists split + balanced journal,
 *   and enqueues `payments.payment.approved.v1` (zero PII) via `@koovela/platform-outbox`.
 */
export async function handlePaymentApproved(
  deps: OnApprovedDeps,
  input: HandlePaymentApprovedInput,
): Promise<HandlePaymentApprovedResult> {
  if (!input.paymentId && !input.pspPaymentRef) {
    return { outcome: 'not_found' };
  }

  const persistJournal = deps.persistJournalEntry ?? defaultPersistJournalEntry;
  const creditPkg = deps.creditPackageForPayment ?? creditPackageForPayment;

  const txOutcome = await deps.tenantDb.transaction().execute(async (trx) => {
    let query = trx
      .selectFrom('payments_payment')
      .select([
        'id',
        'appointment_id',
        'appointment_ref',
        'kind',
        'method',
        'state',
        'amount_cents',
        'currency',
        'psp_payment_ref',
        'last_psp_event_at',
      ]);

    if (input.paymentId) {
      query = query.where('id', '=', input.paymentId);
    } else if (input.pspPaymentRef) {
      query = query.where('psp_payment_ref', '=', input.pspPaymentRef);
    }

    const row = await query.forUpdate().executeTakeFirst();
    if (!row) {
      return { kind: 'not_found' as const };
    }

    const paymentId = String(row.id);
    const currentState = String(row.state);

    // Out-of-order & terminal state guard: never regress refunded/expired/voided/charged_back or re-approve.
    // For already-approved package payments, recover missing credits atomically inside the transaction.
    if (TERMINAL_OR_APPROVED_STATES.has(currentState)) {
      if (currentState === 'approved' && String(row.kind) === 'package') {
        await creditPkg(trx, {
          tenantId: input.tenantId,
          paymentId,
          now: input.occurredAt,
          correlationId: input.correlationId,
          onlyIfUncredited: true,
        });
      }
      return { kind: 'ignored_out_of_order' as const, paymentId };
    }

    if (row.last_psp_event_at !== null && row.last_psp_event_at !== undefined) {
      const lastMs = new Date(row.last_psp_event_at).getTime();
      if (lastMs > input.occurredAt.getTime()) {
        return { kind: 'ignored_out_of_order' as const, paymentId };
      }
    }

    const appointmentId = appointmentOf(row);
    const amountCents = BigInt(row.amount_cents);
    const pspPaymentRef = String(row.psp_payment_ref ?? input.pspPaymentRef ?? '');

    if (String(row.kind) !== 'package' && deps.isAppointmentExpired && (await deps.isAppointmentExpired(appointmentId))) {
      return {
        kind: 'late_payment' as const,
        paymentId,
        appointmentId,
        amountCents,
        pspPaymentRef,
      };
    }

    const pspFeeCents = input.pspFeeCents ?? 0n;

    await trx
      .updateTable('payments_payment')
      .set({
        state: 'approved',
        psp_fee_cents: pspFeeCents.toString(),
        last_psp_event_at: input.occurredAt,
        unknown_since: null,
      })
      .where('id', '=', paymentId)
      .execute();

    if (amountCents > 0n) {
      const resolvedSplitInput =
        deps.buildAndPersistSplit
          ? (input.splitInput ?? (await loadPaymentSplitContext(trx, paymentId)))
          : undefined;
      if (deps.buildAndPersistSplit && resolvedSplitInput) {
        try {
          await deps.buildAndPersistSplit(trx, {
            ...resolvedSplitInput,
            paymentId,
            grossCents: money(amountCents),
            pspFeeCents: money(pspFeeCents),
          });
        } catch (err) {
          splitFailuresTotal.add(1);
          throw err;
        }
      } else {
        const netCents = amountCents - pspFeeCents;
        if (netCents > 0n) {
          const entry = buildJournalEntry({
            kind: 'payment_approved',
            referenceId: paymentId,
            postings: [
              { accountCode: 'psp_receivable', amountCents: asJournalMoney(netCents) },
              { accountCode: 'merchant_payable', amountCents: asJournalMoney(-netCents) },
            ],
          });
          await persistJournal(trx, entry);
        }
      }
    }

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.payment.approved.v1',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: input.occurredAt.toISOString(),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        payment_id: paymentId,
        appointment_id: appointmentId,
        amount_cents: Number(amountCents),
        psp_fee_cents: Number(pspFeeCents),
        currency: String(row.currency ?? 'BRL'),
        method: String(row.method),
      },
    });

    if (String(row.kind) === 'package') {
      await creditPkg(trx, {
        tenantId: input.tenantId,
        paymentId,
        now: input.occurredAt,
        correlationId: input.correlationId,
      });
    } else if (PAYMENT_REQUEST_KINDS.has(String(row.kind))) {
      await markPaymentRequestPaidForPayment(trx, paymentId, input.occurredAt);
    }

    return {
      kind: 'approved' as const,
      paymentId,
      method: String(row.method),
      paymentKind: String(row.kind),
    };
  });

  if (txOutcome.kind === 'late_payment') {
    await handleLatePayment(
      {
        tenantDb: deps.tenantDb,
        provider: deps.provider,
        ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
      },
      {
        tenantId: input.tenantId,
        paymentId: txOutcome.paymentId,
        appointmentId: txOutcome.appointmentId,
        pspPaymentRef: txOutcome.pspPaymentRef,
        amountCents: txOutcome.amountCents,
        correlationId: input.correlationId,
        occurredAt: input.occurredAt,
      },
    );
    return { outcome: 'late_refunded', paymentId: txOutcome.paymentId };
  }

  if (txOutcome.kind === 'not_found') {
    return { outcome: 'not_found' };
  }

  if (txOutcome.kind === 'ignored_out_of_order') {
    return { outcome: 'ignored_out_of_order', paymentId: txOutcome.paymentId };
  }

  // SC-002: da aprovação no PSP até a confirmação gravada aqui (o agendamento confirma pelo evento).
  confirmDurationMs.record(Math.max(0, Date.now() - input.occurredAt.getTime()), { method: txOutcome.method });
  return { outcome: 'approved', paymentId: txOutcome.paymentId };
}

import { randomUUID } from 'node:crypto';
import type { Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely, Transaction } from 'kysely';
import { buildJournalEntry, type ImmutableJournalEntry } from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7.
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export type ChargebackWebhookEventType = 'chargeback.opened' | 'chargeback.won' | 'chargeback.lost';

export interface ChargebackDeps {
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

export interface HandleChargebackWebhookInput {
  readonly tenantId: string;
  readonly eventType: ChargebackWebhookEventType;
  readonly occurredAt: Date;
  readonly correlationId: string;
  readonly payload: Record<string, unknown>;
}

export interface HandleChargebackResult {
  readonly outcome: 'opened' | 'won' | 'lost' | 'already_processed' | 'not_found';
  readonly chargebackId?: string;
  readonly paymentId?: string;
}

export interface ChargebackListItem {
  readonly id: string;
  readonly payment_id: string;
  readonly state: string;
  readonly amount_cents: ReturnType<typeof Number>;
  readonly psp_chargeback_ref: string | null;
  readonly reason_code: string | null;
  readonly due_at: string | null;
  readonly evidence: Record<string, unknown> | null;
  readonly created_at: string | null;
}

function parseBigIntOpt(raw: unknown): bigint | null {
  if (typeof raw === 'bigint') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return BigInt(Math.trunc(raw));
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return BigInt(raw.trim());
  return null;
}

function parseDateOpt(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function parseEvidence(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  return null;
}

/**
 * Handles PSP chargeback webhook lifecycle (`chargeback.opened`, `chargeback.won`, `chargeback.lost`).
 * - `opened`: transitions payment to `charged_back`, inserts `payments_chargeback` (`due_at`, `evidence`),
 *   records `chargeback_opened` journal (`chargeback_reserve` vs `psp_receivable`), emits `payments.chargeback.opened.v1`.
 * - `won` / `lost`: updates chargeback (`won` | `lost`) and payment (`approved` on `won`, `charged_back` on `lost`),
 *   appends new immutable `chargeback_won` / `chargeback_lost` journal postings without modifying prior postings,
 *   emits `payments.chargeback.{won,lost}.v1`.
 */
export async function handleChargebackWebhookEvent(
  deps: ChargebackDeps,
  input: HandleChargebackWebhookInput,
): Promise<HandleChargebackResult> {
  const pspPaymentRef =
    typeof input.payload.pspPaymentRef === 'string' ? input.payload.pspPaymentRef : null;
  const paymentIdArg =
    typeof input.payload.paymentId === 'string' ? input.payload.paymentId : null;
  const pspChargebackRef =
    typeof input.payload.pspChargebackRef === 'string' ? input.payload.pspChargebackRef : null;

  if (!pspPaymentRef && !paymentIdArg) {
    return { outcome: 'not_found' };
  }

  const persistJournal =
    deps.persistJournalEntry ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((trx: Transaction<any>, entry: ImmutableJournalEntry) => persistJournalEntry(trx, entry));

  return deps.tenantDb.transaction().execute(async (trx) => {
    let payQuery = trx
      .selectFrom('payments_payment')
      .select(['id', 'state', 'amount_cents', 'psp_payment_ref']);
    if (paymentIdArg) {
      payQuery = payQuery.where('id', '=', paymentIdArg);
    } else if (pspPaymentRef) {
      payQuery = payQuery.where('psp_payment_ref', '=', pspPaymentRef);
    }

    const payment = await payQuery.forUpdate().executeTakeFirst();
    if (!payment) {
      return { outcome: 'not_found' };
    }

    const paymentId = String(payment.id);

    if (input.eventType === 'chargeback.opened') {
      if (pspChargebackRef) {
        const existingCb = await trx
          .selectFrom('payments_chargeback')
          .select(['id', 'state'])
          .where('psp_chargeback_ref', '=', pspChargebackRef)
          .executeTakeFirst();
        if (existingCb) {
          return {
            outcome: 'already_processed',
            chargebackId: String(existingCb.id),
            paymentId,
          };
        }
      }

      const rawAmt = parseBigIntOpt(input.payload.amountCents ?? input.payload.amount_cents);
      const cbAmountCents = rawAmt !== null && rawAmt > 0n ? rawAmt : BigInt(payment.amount_cents);
      const reasonCode =
        typeof input.payload.reasonCode === 'string'
          ? input.payload.reasonCode
          : typeof input.payload.reason_code === 'string'
            ? input.payload.reason_code
            : null;
      const dueAt = parseDateOpt(input.payload.dueAt ?? input.payload.due_at);
      const evidenceObj = parseEvidence(input.payload.evidence);
      const chargebackId = generateId('chb');

      await trx
        .updateTable('payments_payment')
        .set({
          state: 'charged_back',
          last_psp_event_at: input.occurredAt,
          unknown_since: null,
        })
        .where('id', '=', paymentId)
        .execute();

      await trx
        .insertInto('payments_chargeback')
        .values({
          id: chargebackId,
          payment_id: paymentId,
          state: 'opened',
          amount_cents: cbAmountCents.toString(),
          psp_chargeback_ref: pspChargebackRef,
          reason_code: reasonCode,
          due_at: dueAt,
          evidence: evidenceObj ? JSON.stringify(evidenceObj) : null,
        })
        .execute();

      const entry = buildJournalEntry({
        kind: 'chargeback_opened',
        referenceId: chargebackId,
        postings: [
          { accountCode: 'chargeback_reserve', amountCents: asJournalMoney(cbAmountCents) },
          { accountCode: 'psp_receivable', amountCents: asJournalMoney(-cbAmountCents) },
        ],
      });
      await persistJournal(trx, entry);

      await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
        event_id: randomUUID(),
        event_type: 'payments.chargeback.opened.v1',
        version: 1,
        tenant_id: input.tenantId,
        occurred_at: input.occurredAt.toISOString(),
        actor: { id: 'psp-webhook', type: 'system' },
        correlation_id: input.correlationId,
        data: {
          chargeback_id: chargebackId,
          payment_id: paymentId,
          psp_chargeback_ref: pspChargebackRef,
          reason_code: reasonCode,
          amount_cents: Number(cbAmountCents),
          due_at: dueAt ? dueAt.toISOString() : null,
        },
      });

      return { outcome: 'opened', chargebackId, paymentId };
    }

    // chargeback.won | chargeback.lost
    let cbQuery = trx
      .selectFrom('payments_chargeback')
      .select(['id', 'payment_id', 'state', 'amount_cents'])
      .where('payment_id', '=', paymentId);
    if (pspChargebackRef) {
      cbQuery = cbQuery.where('psp_chargeback_ref', '=', pspChargebackRef);
    }

    const cbRow = await cbQuery.orderBy('created_at', 'desc').forUpdate().executeTakeFirst();
    if (!cbRow) {
      return { outcome: 'not_found', paymentId };
    }

    const chargebackId = String(cbRow.id);
    if (cbRow.state === 'won' || cbRow.state === 'lost') {
      return { outcome: 'already_processed', chargebackId, paymentId };
    }

    const isWon = input.eventType === 'chargeback.won';
    const nextCbState = isWon ? 'won' : 'lost';
    const nextPaymentState = isWon ? 'approved' : 'charged_back';
    const cbAmountCents = BigInt(cbRow.amount_cents);

    await trx
      .updateTable('payments_chargeback')
      .set({ state: nextCbState })
      .where('id', '=', chargebackId)
      .execute();

    await trx
      .updateTable('payments_payment')
      .set({
        state: nextPaymentState,
        last_psp_event_at: input.occurredAt,
      })
      .where('id', '=', paymentId)
      .execute();

    const entry = buildJournalEntry({
      kind: isWon ? 'chargeback_won' : 'chargeback_lost',
      referenceId: chargebackId,
      postings: isWon
        ? [
            { accountCode: 'chargeback_reserve', amountCents: asJournalMoney(-cbAmountCents) },
            { accountCode: 'psp_receivable', amountCents: asJournalMoney(cbAmountCents) },
          ]
        : [
            { accountCode: 'chargeback_reserve', amountCents: asJournalMoney(-cbAmountCents) },
            { accountCode: 'chargeback_loss', amountCents: asJournalMoney(cbAmountCents) },
          ],
    });
    await persistJournal(trx, entry);

    await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: isWon ? 'payments.chargeback.won.v1' : 'payments.chargeback.lost.v1',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: input.occurredAt.toISOString(),
      actor: { id: 'psp-webhook', type: 'system' },
      correlation_id: input.correlationId,
      data: {
        chargeback_id: chargebackId,
        payment_id: paymentId,
        state: nextCbState,
        amount_cents: Number(cbAmountCents),
      },
    });

    return { outcome: nextCbState, chargebackId, paymentId };
  });
}

export async function listChargebacks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDb: Kysely<any>,
  opts: { readonly state?: string | undefined; readonly limit?: number | undefined } = {},
): Promise<ChargebackListItem[]> {
  let query = tenantDb
    .selectFrom('payments_chargeback')
    .select([
      'id',
      'payment_id',
      'state',
      'amount_cents',
      'psp_chargeback_ref',
      'reason_code',
      'due_at',
      'evidence',
      'created_at',
    ]);

  if (opts.state) {
    query = query.where('state', '=', opts.state);
  }

  const rows = await query
    .orderBy('created_at', 'desc')
    .limit(opts.limit ?? 100)
    .execute();

  return rows.map((row) => ({
    id: String(row.id),
    payment_id: String(row.payment_id),
    state: String(row.state),
    amount_cents: Number(row.amount_cents),
    psp_chargeback_ref: row.psp_chargeback_ref ? String(row.psp_chargeback_ref) : null,
    reason_code: row.reason_code ? String(row.reason_code) : null,
    due_at: row.due_at ? new Date(row.due_at as string | Date).toISOString() : null,
    evidence: parseEvidence(row.evidence),
    created_at: row.created_at ? new Date(row.created_at as string | Date).toISOString() : null,
  }));
}

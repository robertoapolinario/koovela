import { randomUUID } from 'node:crypto';
import type { Money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import type { Kysely, Transaction } from 'kysely';
import { buildJournalEntry, type ImmutableJournalEntry } from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';
import { chargebacksTotal } from '../metrics.ts';
import { appointmentOf } from '../checkout/payment-appointment.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';

const asJournalMoney = (cents: bigint): Money => cents as unknown as Money;

const VALID_CHARGEBACK_PAYMENT_STATES = new Set(['approved', 'partially_refunded', 'refunded']);

const FORBIDDEN_EVIDENCE_KEYS = new Set([
  'name',
  'holder_name',
  'holdername',
  'phone',
  'email',
  'cpf',
  'cnpj',
  'document',
  'holder_document',
  'holderdocument',
  'pan',
  'card_number',
  'cardnumber',
  'cvv',
  'cvc',
  'bank_account',
  'bankaccount',
]);

function sanitizeEvidence(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeEvidence(item));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_EVIDENCE_KEYS.has(k.toLowerCase())) {
        continue;
      }
      out[k] = sanitizeEvidence(v);
    }
    return out;
  }
  return value;
}

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7.
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export type ChargebackWebhookEventType = 'chargeback.opened' | 'chargeback.won' | 'chargeback.lost';

export interface ChargebackOpenedNotification {
  readonly tenantId: string;
  readonly chargebackId: string;
  readonly paymentId: string;
  readonly appointmentId: string;
  readonly amountCents: bigint;
  readonly dueAt: Date | null;
  readonly reasonCode: string | null;
}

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
  readonly gatherEvidence?:
    | ((ctx: {
        readonly tenantId: string;
        readonly paymentId: string;
        readonly appointmentId: string;
      }) => Promise<Record<string, unknown> | null | undefined>)
    | undefined;
  readonly onChargebackOpened?:
    | ((info: ChargebackOpenedNotification) => Promise<void> | void)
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
  readonly outcome:
    | 'opened'
    | 'won'
    | 'lost'
    | 'already_processed'
    | 'not_found'
    | 'ignored_out_of_order'
    | 'ignored_invalid';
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
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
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
 * Handles PSP chargeback webhook lifecycle (`chargeback.opened`, `chargeback.won`, `chargeback.lost`).
 * - `opened`: validates payment eligibility (online, non-voided, positive amount, valid state, amount <= gross,
 *   out-of-order `last_psp_event_at` guard), transitions payment to `charged_back`, assembles and PII-sanitizes
 *   `evidence`, inserts `payments_chargeback`, records `chargeback_opened` journal, emits `payments.chargeback.opened.v1`,
 *   and invokes `onChargebackOpened` after commit.
 * - `won` / `lost`: guards out-of-order (`not_found` when `opened` missing, `ignored_out_of_order` on stale timestamp),
 *   updates chargeback (`won` | `lost`) and payment (`partially_refunded` if settled refunds exist else `approved` on `won`,
 *   `charged_back` on `lost`), appends immutable `chargeback_won` / `chargeback_lost` journal postings,
 *   emits `payments.chargeback.{won,lost}.v1`.
 */
export async function handleChargebackWebhookEvent(
  deps: ChargebackDeps,
  input: HandleChargebackWebhookInput,
): Promise<HandleChargebackResult> {
  const pspPaymentRef = readStrOpt(input.payload, 'pspPaymentRef', 'psp_payment_ref');
  const paymentIdArg = readStrOpt(input.payload, 'paymentId', 'payment_id');
  const pspChargebackRef = readStrOpt(input.payload, 'pspChargebackRef', 'psp_chargeback_ref');

  if (!pspPaymentRef && !paymentIdArg) {
    return { outcome: 'not_found' };
  }

  const persistJournal =
    deps.persistJournalEntry ??
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((trx: Transaction<any>, entry: ImmutableJournalEntry) => persistJournalEntry(trx, entry));

  let openedNotification: ChargebackOpenedNotification | undefined;

  const result = await deps.tenantDb.transaction().execute(async (trx): Promise<HandleChargebackResult> => {
    let payQuery = trx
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
        'last_psp_event_at',
      ]);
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
    const appointmentId = appointmentOf(payment);
    const lastEventMs =
      payment.last_psp_event_at !== null && payment.last_psp_event_at !== undefined
        ? new Date(payment.last_psp_event_at as string | Date).getTime()
        : null;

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

      if (lastEventMs !== null && lastEventMs > input.occurredAt.getTime()) {
        return { outcome: 'ignored_out_of_order', paymentId };
      }

      const methodStr = String(payment.method ?? '');
      const paymentGrossCents = BigInt(payment.amount_cents);
      const currentPaymentState = String(payment.state);

      if (
        (payment.on_site_method !== null && payment.on_site_method !== undefined) ||
        methodStr.startsWith('on_site_') ||
        (payment.voided_at !== null && payment.voided_at !== undefined) ||
        paymentGrossCents <= 0n ||
        !VALID_CHARGEBACK_PAYMENT_STATES.has(currentPaymentState)
      ) {
        return { outcome: 'ignored_invalid', paymentId };
      }

      const rawAmt = parseBigIntOpt(input.payload.amountCents ?? input.payload.amount_cents);
      const cbAmountCents = rawAmt !== null ? rawAmt : paymentGrossCents;
      if (cbAmountCents <= 0n || cbAmountCents > paymentGrossCents) {
        return { outcome: 'ignored_invalid', paymentId };
      }

      const reasonCode = readStrOpt(input.payload, 'reasonCode', 'reason_code');
      const dueAt = parseDateOpt(input.payload.dueAt ?? input.payload.due_at);
      const payloadEvidence = parseEvidence(input.payload.evidence);
      const gatheredEvidence = deps.gatherEvidence
        ? await deps.gatherEvidence({
            tenantId: input.tenantId,
            paymentId,
            appointmentId,
          })
        : null;

      const assembledEvidence: Record<string, unknown> = {
        appointment_id: appointmentId,
        ...(gatheredEvidence && typeof gatheredEvidence === 'object' ? gatheredEvidence : {}),
        ...(payloadEvidence ?? {}),
      };
      const sanitizedEvidence = sanitizeEvidence(assembledEvidence) as Record<string, unknown>;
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
          evidence: JSON.stringify(sanitizedEvidence),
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
          appointment_id: appointmentId,
          state: 'opened',
          psp_chargeback_ref: pspChargebackRef,
          reason_code: reasonCode,
          amount_cents: Number(cbAmountCents),
          due_at: dueAt ? dueAt.toISOString() : null,
        },
      });

      openedNotification = {
        tenantId: input.tenantId,
        chargebackId,
        paymentId,
        appointmentId,
        amountCents: cbAmountCents,
        dueAt,
        reasonCode,
      };

      return { outcome: 'opened', chargebackId, paymentId };
    }

    // chargeback.won | chargeback.lost
    let cbQuery = trx
      .selectFrom('payments_chargeback')
      .select([
        'id',
        'payment_id',
        'state',
        'amount_cents',
        'psp_chargeback_ref',
        'reason_code',
        'due_at',
      ])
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

    if (lastEventMs !== null && lastEventMs > input.occurredAt.getTime()) {
      return { outcome: 'ignored_out_of_order', chargebackId, paymentId };
    }

    const isWon = input.eventType === 'chargeback.won';
    const nextCbState = isWon ? 'won' : 'lost';
    let nextPaymentState: 'approved' | 'partially_refunded' | 'charged_back' = 'charged_back';

    if (isWon) {
      const settledRefund = await trx
        .selectFrom('payments_refund')
        .select(['id'])
        .where('payment_id', '=', paymentId)
        .where('state', '=', 'settled')
        .limit(1)
        .executeTakeFirst();
      nextPaymentState = settledRefund ? 'partially_refunded' : 'approved';
    }

    const cbAmountCents = BigInt(cbRow.amount_cents);
    const cbRef = cbRow.psp_chargeback_ref ? String(cbRow.psp_chargeback_ref) : pspChargebackRef;
    const cbReason = cbRow.reason_code ? String(cbRow.reason_code) : null;
    const cbDueAt = cbRow.due_at ? new Date(cbRow.due_at as string | Date).toISOString() : null;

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
        appointment_id: appointmentId,
        state: nextCbState,
        psp_chargeback_ref: cbRef,
        reason_code: cbReason,
        amount_cents: Number(cbAmountCents),
        due_at: cbDueAt,
      },
    });

    return { outcome: nextCbState, chargebackId, paymentId };
  });

  if (result.outcome === 'opened' && deps.onChargebackOpened && openedNotification) {
    await deps.onChargebackOpened(openedNotification);
  }

  chargebacksTotal.add(1, { event: input.eventType, outcome: result.outcome });
  return result;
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

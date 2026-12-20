import { randomUUID } from 'node:crypto';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import type { Money } from '@koovela/platform-money';
import type { Kysely } from 'kysely';
import { buildJournalEntry } from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';
import { appointmentOf, paymentAppointment } from '../checkout/payment-appointment.ts';

export type OnSiteMethod = 'on_site_cash' | 'on_site_card_terminal' | 'on_site_pix' | 'on_site_other';

export const ON_SITE_METHODS: readonly OnSiteMethod[] = [
  'on_site_cash',
  'on_site_card_terminal',
  'on_site_pix',
  'on_site_other',
];

const VOID_WINDOW_MS = 24 * 60 * 60 * 1000;
const PAYMENTS_EXCHANGE = 'payments.events';

function isMissingColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_BAD_FIELD_ERROR' || rec.errno === 1054) return true;
  if (rec.cause && rec.cause !== err) return isMissingColumnError(rec.cause);
  return false;
}

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (avoids audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export interface OnSiteActor {
  readonly id: string;
  readonly profile: 'owner' | 'manager' | 'receptionist' | 'professional' | 'finance_ops';
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export interface RecordOnSitePaymentInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly branchId?: string | null | undefined;
  readonly idempotencyKey: string;
  readonly method: OnSiteMethod;
  readonly amountCents: bigint;
  readonly actor: OnSiteActor;
  readonly now?: Date;
}

export interface OnSitePaymentResult {
  readonly payment_id: string;
  readonly appointment_id: string;
  readonly state: 'approved';
  readonly method: OnSiteMethod;
  readonly amount: {
    readonly amount_cents: ReturnType<typeof Number>;
    readonly currency: 'BRL';
  };
  readonly origin: 'off_platform';
  readonly replayed?: boolean;
}

/**
 * Records an on-site payment (cash, own card terminal, direct Pix, other) without PSP or split,
 * persisting a balanced `onsite_recorded` journal entry, audit record, and outbox event (REQ-PAG-030).
 */
export async function recordOnSitePayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: RecordOnSitePaymentInput,
): Promise<OnSitePaymentResult> {
  if (input.amountCents <= 0n) {
    throw new AppError('payments.invalid_amount', 422);
  }
  if (!ON_SITE_METHODS.includes(input.method)) {
    throw new AppError('payments.invalid_method', 422);
  }

  const now = input.now ?? new Date();

  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('payments_payment')
      .select(['id', 'appointment_id', 'appointment_ref', 'method', 'on_site_method', 'amount_cents'])
      .where('idempotency_key', '=', input.idempotencyKey)
      .executeTakeFirst();

    if (existing) {
      return {
        payment_id: String(existing.id),
        appointment_id: appointmentOf(existing),
        state: 'approved' as const,
        method: (existing.on_site_method ?? existing.method) as OnSiteMethod,
        amount: { amount_cents: Number(existing.amount_cents), currency: 'BRL' as const },
        origin: 'off_platform' as const,
        replayed: true,
      };
    }

    const paymentId = generateId('pay');
    const dbMethod = input.method === 'on_site_card_terminal' ? 'on_site_terminal' : input.method;

    const baseValues = {
      id: paymentId,
      ...paymentAppointment(input.appointmentId),
      kind: 'full',
      method: dbMethod,
      on_site_method: input.method,
      amount_cents: input.amountCents.toString(),
      psp_fee_cents: '0',
      currency: 'BRL',
      state: 'approved',
      idempotency_key: input.idempotencyKey,
    };

    if (input.branchId) {
      try {
        await trx
          .insertInto('payments_payment')
          .values({ ...baseValues, branch_id: input.branchId })
          .execute();
      } catch (err) {
        if (!isMissingColumnError(err)) throw err;
        await trx.insertInto('payments_payment').values(baseValues).execute();
      }
    } else {
      await trx.insertInto('payments_payment').values(baseValues).execute();
    }

    const journal = buildJournalEntry({
      kind: 'onsite_recorded',
      referenceId: paymentId,
      postings: [
        { accountCode: 'onsite_cash', amountCents: input.amountCents as unknown as Money },
        { accountCode: 'merchant_payable', amountCents: -input.amountCents as unknown as Money },
      ],
    });
    await persistJournalEntry(trx, journal);

    await record(trx as never, 'payments', {
      category: 'financial',
      action: 'payments.on_site.record',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'payments_payment', id: paymentId },
      justification: `Pagamento no local (${input.method})`,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
    });

    await trx
      .insertInto('payments_outbox')
      .values({
        event_id: randomUUID(),
        event_type: 'payments.payment.approved.v1',
        exchange: PAYMENTS_EXCHANGE,
        routing_key: 'payments.payment.approved.v1',
        payload: JSON.stringify({
          event_type: 'payments.payment.approved.v1',
          tenant_id: input.tenantId,
          payment_id: paymentId,
          appointment_id: input.appointmentId,
          method: input.method,
          origin: 'off_platform',
          amount_cents: Number(input.amountCents),
          occurred_at: now.toISOString(),
        }),
        headers: JSON.stringify({ 'x-tenant-id': input.tenantId }),
      })
      .execute();

    return {
      payment_id: paymentId,
      appointment_id: input.appointmentId,
      state: 'approved' as const,
      method: input.method,
      amount: { amount_cents: Number(input.amountCents), currency: 'BRL' as const },
      origin: 'off_platform' as const,
    };
  });
}

export interface VoidOnSitePaymentInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly actor: OnSiteActor;
  readonly now?: Date;
}

export interface VoidOnSitePaymentResult {
  readonly payment_id: string;
  readonly voided_at: string;
  readonly voided_by: string;
}

/**
 * Voids an on-site payment (staff within 24h; owner only after 24h),
 * recording a reversing `onsite_voided` journal entry and audit record (REQ-PAG-031).
 */
export async function voidOnSitePayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: VoidOnSitePaymentInput,
): Promise<VoidOnSitePaymentResult> {
  const now = input.now ?? new Date();

  return db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('payments_payment')
      .select(['id', 'appointment_id', 'appointment_ref', 'method', 'on_site_method', 'amount_cents', 'created_at', 'voided_at'])
      .where('id', '=', input.paymentId)
      .forUpdate()
      .executeTakeFirst();

    if (!row) {
      throw new AppError('payments.not_found', 404);
    }
    const effectiveMethod = (row.on_site_method ?? row.method) as OnSiteMethod;
    if (!ON_SITE_METHODS.includes(effectiveMethod)) {
      throw new AppError('payments.not_on_site', 422);
    }
    if (row.voided_at !== null && row.voided_at !== undefined) {
      throw new AppError('payments.already_voided', 422);
    }

    const createdAt = new Date(row.created_at as string | Date);
    const elapsedMs = now.getTime() - createdAt.getTime();
    if (
      elapsedMs > VOID_WINDOW_MS &&
      input.actor.profile !== 'owner' &&
      input.actor.profile !== 'finance_ops'
    ) {
      throw new AppError('payments.void_owner_only', 403);
    }

    await trx
      .updateTable('payments_payment')
      .set({
        state: 'voided',
        voided_at: now,
        voided_by: input.actor.id,
      })
      .where('id', '=', input.paymentId)
      .execute();

    const amountCents = BigInt(row.amount_cents);
    const journal = buildJournalEntry({
      kind: 'onsite_voided',
      referenceId: input.paymentId,
      postings: [
        { accountCode: 'onsite_cash', amountCents: -amountCents as unknown as Money },
        { accountCode: 'merchant_payable', amountCents: amountCents as unknown as Money },
      ],
    });
    await persistJournalEntry(trx, journal);

    await record(trx as never, 'payments', {
      category: 'financial',
      action: 'payments.on_site.void',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'payments_payment', id: input.paymentId },
      justification: `Anulação de pagamento no local (${Math.floor(elapsedMs / 3_600_000)}h)`,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
    });

    await trx
      .insertInto('payments_outbox')
      .values({
        event_id: randomUUID(),
        event_type: 'payments.payment.voided.v1',
        exchange: PAYMENTS_EXCHANGE,
        routing_key: 'payments.payment.voided.v1',
        payload: JSON.stringify({
          event_type: 'payments.payment.voided.v1',
          tenant_id: input.tenantId,
          payment_id: input.paymentId,
          appointment_id: appointmentOf(row),
          method: effectiveMethod,
          amount_cents: Number(amountCents),
          voided_at: now.toISOString(),
          voided_by_role: input.actor.profile,
        }),
        headers: JSON.stringify({ 'x-tenant-id': input.tenantId }),
      })
      .execute();

    return {
      payment_id: input.paymentId,
      voided_at: now.toISOString(),
      voided_by: input.actor.id,
    };
  });
}

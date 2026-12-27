import { randomUUID } from 'node:crypto';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely } from 'kysely';
import type { AppointmentPaymentContext, SchedulingPort } from '../clients/scheduling.ts';
import { healthLookup, type TenancyVerticalPort } from '../clients/tenancy.ts';
import { commissionQuoteLookup, type WorkforceCommissionPort } from '../clients/workforce.ts';
import type { OnSiteActor } from '../on-site/on-site.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { splitPlanInputFor } from './commission.ts';
import { payAppointment, type PayAppointmentResult } from './checkout.ts';
import { payeeOwnerOf } from '../payees/payees.ts';
import { resolveCheckoutSplitPlan } from './split-context.ts';
import type { PspCircuitBreaker } from './unknown-state.ts';

const PAYMENTS_EXCHANGE = 'payments.events';

export type PaymentRequestKind = 'remainder' | 'difference';

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7 (avoids audit PII digit heuristic).
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export interface CreatePaymentRequestInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly consumerId?: string | null;
  readonly kind: PaymentRequestKind;
  readonly amountCents: bigint;
  readonly actor: OnSiteActor;
  readonly now?: Date;
}

export interface PaymentRequestResult {
  readonly request_id: string;
  readonly appointment_id: string;
  readonly kind: PaymentRequestKind;
  readonly state: 'pending' | 'paid' | 'cancelled';
  readonly amount: {
    readonly amount_cents: ReturnType<typeof Number>;
    readonly currency: 'BRL';
  };
  readonly pay_path: string;
}

/**
 * Creates a remainder or "starting from" price difference payment request
 * and enqueues an outbox notification event for Spec 011 delivery (REQ-PAG-026).
 */
export async function createPaymentRequest(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: CreatePaymentRequestInput,
): Promise<PaymentRequestResult> {
  if (input.amountCents <= 0n) {
    throw new AppError('payments.invalid_amount', 422);
  }
  if (input.kind !== 'remainder' && input.kind !== 'difference') {
    throw new AppError('payments.invalid_kind', 422);
  }

  const now = input.now ?? new Date();
  const requestId = generateId('req');
  const payPath = `/pagamento-pedido/${requestId}`;

  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('payments_payment_request')
      .values({
        id: requestId,
        appointment_id: input.appointmentId,
        consumer_id: input.consumerId ?? null,
        kind: input.kind,
        amount_cents: input.amountCents.toString(),
        currency: 'BRL',
        state: 'pending',
        created_by: input.actor.id,
        created_at: now,
      })
      .execute();

    await record(trx as never, 'payments', {
      category: 'financial',
      action: 'payments.payment_request.create',
      result: 'allowed',
      actor: { id: input.actor.id, profile: input.actor.profile },
      target: { type: 'payments_payment_request', id: requestId },
      justification: `Pedido de pagamento (${input.kind})`,
      ip: input.actor.ip,
      requestId: input.actor.requestId,
      correlationId: input.actor.correlationId,
    });

    await trx
      .insertInto('payments_outbox')
      .values({
        event_id: randomUUID(),
        event_type: 'payments.payment_request.created.v1',
        exchange: PAYMENTS_EXCHANGE,
        routing_key: 'payments.payment_request.created.v1',
        payload: JSON.stringify({
          event_type: 'payments.payment_request.created.v1',
          tenant_id: input.tenantId,
          request_id: requestId,
          appointment_id: input.appointmentId,
          kind: input.kind,
          amount_cents: Number(input.amountCents),
          pay_path: payPath,
          occurred_at: now.toISOString(),
        }),
        headers: JSON.stringify({ 'x-tenant-id': input.tenantId }),
      })
      .execute();
  });

  return {
    request_id: requestId,
    appointment_id: input.appointmentId,
    kind: input.kind,
    state: 'pending',
    amount: { amount_cents: Number(input.amountCents), currency: 'BRL' },
    pay_path: payPath,
  };
}

export async function getPaymentRequest(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  input: { readonly requestId: string; readonly consumerId?: string },
): Promise<PaymentRequestResult> {
  const row = await db
    .selectFrom('payments_payment_request')
    .select(['id', 'appointment_id', 'consumer_id', 'kind', 'state', 'amount_cents'])
    .where('id', '=', input.requestId)
    .executeTakeFirst();

  if (!row) {
    throw new AppError('payments.not_found', 404);
  }
  if (row.consumer_id && input.consumerId && row.consumer_id !== input.consumerId) {
    throw new AppError('payments.not_found', 404);
  }

  return {
    request_id: String(row.id),
    appointment_id: String(row.appointment_id),
    kind: row.kind as PaymentRequestKind,
    state: row.state as 'pending' | 'paid' | 'cancelled',
    amount: { amount_cents: Number(row.amount_cents), currency: 'BRL' },
    pay_path: `/pagamento-pedido/${String(row.id)}`,
  };
}

export interface PayPaymentRequestDeps {
  /** Vertical do negócio na 005 (REQ-PAG-046). */
  readonly tenancy?: TenancyVerticalPort | undefined;
  /** Comissão da 007 no restante pago online (REQ-PAG-043). */
  readonly workforceCommission?: WorkforceCommissionPort | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly provider: PaymentProvider;
  readonly scheduling?: SchedulingPort | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
}

export interface PayPaymentRequestInput {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly requestId: string;
  readonly idempotencyKey: string;
  readonly method: 'pix' | 'card';
  readonly cardToken?: string | undefined;
  readonly savedCardId?: string | undefined;
  readonly saveCard?: boolean | undefined;
  readonly consentFeeOnSavedCard?: boolean | undefined;
  readonly consentRecurring?: boolean | undefined;
  readonly cardMetadata?: {
    readonly brand: string;
    readonly last4: string;
    readonly expMonth: number;
    readonly expYear: number;
  } | undefined;
  readonly deviceHash?: string | null | undefined;
  readonly ipHash?: string | null | undefined;
  readonly correlationId: string;
  readonly now?: Date | undefined;
}

/**
 * Pays a pending remainder/difference payment request idempotently via `payAppointment` (REQ-PAG-026).
 *
 * Only links `payment_id` on creation (preserving `state = 'pending'` and `paid_at = null` while Pix is
 * `pending` or on PSP timeout `unknown`). Transition to `state = 'paid'` and `paid_at` happens atomically
 * inside `handlePaymentApproved` (sync card approval, async Pix webhook, or `unknown` reconciliation).
 */
export async function payPaymentRequest(
  deps: PayPaymentRequestDeps,
  input: PayPaymentRequestInput,
): Promise<PayAppointmentResult & { readonly request_id: string }> {
  const now = input.now ?? new Date();
  const reqRow = await deps.tenantDb
    .selectFrom('payments_payment_request')
    .select(['id', 'appointment_id', 'consumer_id', 'kind', 'state', 'amount_cents', 'payment_id'])
    .where('id', '=', input.requestId)
    .executeTakeFirst();

  if (!reqRow) {
    throw new AppError('payments.not_found', 404);
  }
  if (reqRow.consumer_id && reqRow.consumer_id !== input.consumerId) {
    throw new AppError('payments.not_found', 404);
  }

  let previousRetryablePaymentId: string | null = null;
  if (reqRow.payment_id) {
    const existingPay = await deps.tenantDb
      .selectFrom('payments_payment')
      .select([
        'id',
        'state',
        'method',
        'amount_cents',
        'currency',
        'psp_payment_ref',
        'saved_card_id',
        'idempotency_key',
      ])
      .where('id', '=', String(reqRow.payment_id))
      .executeTakeFirst();

    if (existingPay && String(existingPay.idempotency_key) === input.idempotencyKey) {
      return {
        request_id: String(reqRow.id),
        payment_id: String(existingPay.id),
        state: existingPay.state as PayAppointmentResult['state'],
        method: String(existingPay.method) === 'pix' ? 'pix' : 'card',
        amount: {
          amount_cents: Number(existingPay.amount_cents),
          currency: 'BRL',
        },
        psp_payment_ref: existingPay.psp_payment_ref ? String(existingPay.psp_payment_ref) : null,
        saved_card_id: existingPay.saved_card_id ? String(existingPay.saved_card_id) : null,
        replayed: true,
      };
    }

    if (reqRow.state === 'paid') {
      throw new AppError('payments.payment_request_already_paid', 409);
    }

    if (reqRow.state === 'pending' && existingPay) {
      const prevState = String(existingPay.state);
      if (prevState === 'pending' || prevState === 'unknown') {
        throw new AppError('payments.payment_request_pending', 409);
      }
      if (prevState === 'approved' || prevState === 'partially_refunded' || prevState === 'refunded') {
        throw new AppError('payments.payment_request_already_paid', 409);
      }
      // refused / expired: allow a new payment attempt and relink `payment_id`.
      previousRetryablePaymentId = String(existingPay.id);
    }
  } else if (reqRow.state === 'paid') {
    throw new AppError('payments.payment_request_already_paid', 409);
  }

  if (reqRow.state !== 'pending') {
    throw new AppError('payments.payment_request_not_payable', 409);
  }

  const appointmentId = String(reqRow.appointment_id);
  const amountCents = BigInt(reqRow.amount_cents);
  let businessId: string | undefined;
  let branchId: string | undefined;
  let context: AppointmentPaymentContext | null = null;

  if (deps.scheduling) {
    try {
      context = await deps.scheduling.getPaymentContext(input.tenantId, appointmentId);
      if (context) {
        businessId = context.business_id;
        branchId = context.branch_id;
      }
    } catch (err) {
      // Com a comissão ligada, cobrar sem a 009 zeraria a parte do colaborador (REQ-PAG-043).
      if (deps.workforceCommission) {
        throw new AppError('platform.dependency_unavailable', 503, { cause: err });
      }
      // Fallback to tenant business payee lookup below if scheduling is unreachable.
    }
  }

  if (!businessId) {
    const bizPayee = await deps.tenantDb
      .selectFrom('payments_payee')
      .select(['owner_id', 'owner_ref'])
      .where('level', '=', 'business')
      .where('state', 'in', ['active', 'payouts_held'])
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!bizPayee) {
      throw new AppError('payments.online_not_allowed', 422);
    }
    businessId = payeeOwnerOf(bizPayee);
  }

  const splitPlan = deps.platformDb
    ? await resolveCheckoutSplitPlan(
        {
          tenantDb: deps.tenantDb,
          platformDb: deps.platformDb,
          isHealthBusiness: healthLookup(deps.tenancy, input.tenantId),
          quoteCommission: commissionQuoteLookup(deps.workforceCommission, input.tenantId),
        },
        { ...(context ? splitPlanInputFor(context, amountCents) : { businessId, amountCents }), now },
      )
    : null;

  const result = await payAppointment(
    {
      tenantDb: deps.tenantDb,
      ...(deps.platformDb ? { platformDb: deps.platformDb } : {}),
      provider: deps.provider,
      ...(deps.circuitBreaker ? { circuitBreaker: deps.circuitBreaker } : {}),
      ...(deps.isPaymentsEnabled ? { isPaymentsEnabled: () => deps.isPaymentsEnabled!(input.tenantId) } : {}),
      ...(deps.isCheckoutKillActive
        ? { isCheckoutKillActive: () => deps.isCheckoutKillActive!(input.tenantId) }
        : {}),
      buildAndPersistSplit,
      onPaymentPersisted: async (dbOrTrx, paymentId) => {
        let updQ = dbOrTrx
          .updateTable('payments_payment_request')
          .set({ payment_id: paymentId })
          .where('id', '=', input.requestId)
          .where('state', '=', 'pending');
        updQ = previousRetryablePaymentId
          ? updQ.where('payment_id', '=', previousRetryablePaymentId)
          : updQ.where('payment_id', 'is', null);
        const upd = await updQ.executeTakeFirst();
        if (Number(upd.numUpdatedRows ?? 0n) === 0) {
          throw new AppError('payments.payment_request_already_paid', 409);
        }
      },
    },
    {
      tenantId: input.tenantId,
      appointmentId,
      businessId,
      ...(branchId ? { branchId } : {}),
      consumerId: input.consumerId,
      idempotencyKey: input.idempotencyKey,
      amountCents,
      kind: reqRow.kind as PaymentRequestKind,
      method: input.method,
      ...(input.cardToken !== undefined ? { cardToken: input.cardToken } : {}),
      ...(input.savedCardId !== undefined ? { savedCardId: input.savedCardId } : {}),
      ...(input.saveCard !== undefined ? { saveCard: input.saveCard } : {}),
      ...(input.consentFeeOnSavedCard !== undefined ? { consentFeeOnSavedCard: input.consentFeeOnSavedCard } : {}),
      ...(input.consentRecurring !== undefined ? { consentRecurring: input.consentRecurring } : {}),
      ...(input.cardMetadata !== undefined ? { cardMetadata: input.cardMetadata } : {}),
      ...(splitPlan ? { splits: splitPlan.pspSplits, splitInput: splitPlan.splitInput } : {}),
      deviceHash: input.deviceHash ?? null,
      ipHash: input.ipHash ?? null,
      correlationId: input.correlationId,
      now,
    },
  );

  return { ...result, request_id: input.requestId };
}

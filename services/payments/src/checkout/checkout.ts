import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import { enqueue } from '@koovela/platform-outbox';
import {
  PspTimeoutError,
  PspUnavailableError,
  type PaymentProvider,
  type SplitRule,
} from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import type { ImmutableJournalEntry } from '../ledger/journal.ts';
import { isOnlinePaymentAllowed } from '../payees/payees.ts';
import { createKyselyIdempotencyStore } from '../webhooks/kysely-stores.ts';
import { withIdempotency, type IdempotencyStore } from '../webhooks/receiver.ts';
import {
  handlePaymentApproved,
  type BuildSplitContractInput,
  type BuildSplitContractResult,
  type SplitContextInput,
} from './on-approved.ts';
import { ownedBy, savedCardOwner } from './cards.ts';
import { hasUnknownPaymentForAppointment, type PspCircuitBreaker } from './unknown-state.ts';
import { paymentAppointment } from './payment-appointment.ts';
import { savePaymentSplitContext } from './split-context.ts';

const PAYMENTS_DOMAIN = 'payments';
const PAYMENTS_EXCHANGE = 'payments.events';
export const MAX_PIX_TTL_SECONDS = 1800; // 30 minutes (REQ-PAG-021)
const DEFAULT_CARD_ATTEMPT_LIMIT = 5;
const DEFAULT_CARD_ATTEMPT_WINDOW_MS = 3_600_000;

const FORBIDDEN_CARD_FIELDS = ['pan', 'cardNumber', 'card_number', 'cvv', 'cvc', 'securityCode', 'security_code'];

function generateId(prefix: string): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7.
  return `${prefix}_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export interface UsableSavedCardContract {
  readonly cardId: string;
  readonly pspCardToken: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
}

export interface SaveCardContractInput {
  readonly consumerId: string;
  readonly pspCardToken: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number;
  readonly expYear: number;
  readonly consentPurchase: boolean;
  readonly consentFee?: boolean;
  readonly consentRecurring?: boolean;
  readonly now?: Date;
}

export interface SavedCardViewContract {
  readonly card_id: string;
  readonly brand: string;
  readonly last4: string;
  readonly exp_month: number;
  readonly exp_year: number;
  readonly is_expired: boolean;
}

export interface CheckoutDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly idempotencyStore?: IdempotencyStore;
  readonly circuitBreaker?: PspCircuitBreaker;
  readonly isCheckoutKillActive?: () => Promise<boolean> | boolean;
  readonly isPaymentsEnabled?: () => Promise<boolean> | boolean;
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
  readonly assertCardAttemptAllowed?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    platformDb: Kysely<any>,
    input: {
      readonly consumerId: string;
      readonly deviceHash?: string | null;
      readonly ipHash?: string | null;
      readonly now?: Date;
      readonly limit?: number;
      readonly windowMs?: number;
    },
  ) => Promise<void>;
  readonly recordRefusedCardAttempt?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    platformDb: Kysely<any>,
    input: {
      readonly consumerId: string;
      readonly deviceHash?: string | null;
      readonly ipHash?: string | null;
      readonly now?: Date;
    },
  ) => Promise<number>;
  readonly getUsableSavedCard?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    platformDb: Kysely<any>,
    consumerId: string,
    cardId: string,
    requiredConsent: 'purchase' | 'fee' | 'recurring',
    now?: Date,
  ) => Promise<UsableSavedCardContract>;
  readonly saveCard?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    platformDb: Kysely<any>,
    input: SaveCardContractInput,
  ) => Promise<SavedCardViewContract>;
  /** Hook opcional executado logo após persistir o pagamento (ex.: compra de pacote, T056/T078). */
  readonly onPaymentPersisted?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dbOrTrx: Kysely<any> | Transaction<any>,
    paymentId: string,
  ) => Promise<void>;
}

export interface PayAppointmentInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly businessId: string;
  /** Filial do agendamento (009), base do financeiro por filial (US7); vem do contexto de pagamento. */
  readonly branchId?: string;
  readonly consumerId: string;
  readonly idempotencyKey: string;
  readonly amountCents: bigint;
  readonly currency?: 'BRL';
  readonly kind?: 'deposit' | 'full' | 'fine' | 'remainder' | 'difference' | 'package' | 'booking_fee';
  readonly method: 'pix' | 'card';
  readonly cardToken?: string;
  readonly savedCardId?: string;
  /**
   * Cobrança iniciada pelo estabelecimento, sem o consumidor presente (série, T088): exige consentimento
   * recorrente e não conta no limite de recusas do consumidor (REQ-PAG-025).
   */
  readonly merchantInitiated?: boolean;
  readonly saveCard?: boolean;
  readonly consentPurchase?: boolean;
  readonly consentFeeOnSavedCard?: boolean;
  readonly consentRecurring?: boolean;
  readonly cardMetadata?: {
    readonly brand: string;
    readonly last4: string;
    readonly expMonth: number;
    readonly expYear: number;
  };
  readonly holdExpiresAt?: Date;
  readonly onSiteFallbackAllowed?: boolean;
  readonly deviceHash?: string | null;
  readonly ipHash?: string | null;
  readonly splits?: readonly SplitRule[];
  readonly splitInput?: SplitContextInput;
  readonly correlationId: string;
  readonly now?: Date;
}

export interface PayAppointmentResult {
  readonly payment_id: string;
  readonly state:
    | 'pending'
    | 'unknown'
    | 'approved'
    | 'failed'
    | 'expired'
    | 'partially_refunded'
    | 'refunded'
    | 'charged_back';
  readonly method: 'pix' | 'card';
  readonly amount: {
    readonly amount_cents: ReturnType<typeof Number>;
    readonly currency: 'BRL';
  };
  readonly pix?: {
    readonly qr_code_svg: string;
    readonly copy_paste: string;
    readonly expires_at: string;
  };
  readonly psp_payment_ref?: string | null;
  readonly saved_card_id?: string | null;
  readonly replayed?: boolean;
}

function isCardExpired(expMonth: number, expYear: number, now: Date): boolean {
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth() + 1;
  return expYear < currentYear || (expYear === currentYear && expMonth < currentMonth);
}

async function defaultAssertCardAttemptAllowed(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: {
    readonly consumerId: string;
    readonly deviceHash?: string | null;
    readonly ipHash?: string | null;
    readonly now?: Date;
    readonly limit?: number;
    readonly windowMs?: number;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const limit = input.limit ?? DEFAULT_CARD_ATTEMPT_LIMIT;
  const windowStart = new Date(now.getTime() - (input.windowMs ?? DEFAULT_CARD_ATTEMPT_WINDOW_MS));

  const consumerRows = await platformDb
    .selectFrom('payments_card_attempt')
    .select(['id'])
    .where('consumer_id', '=', input.consumerId)
    .where('refused_at', '>=', windowStart)
    .execute();

  if (consumerRows.length >= limit) {
    throw new AppError('payments.card_attempts_limited', 429);
  }

  if (input.deviceHash) {
    const deviceRows = await platformDb
      .selectFrom('payments_card_attempt')
      .select(['id'])
      .where('device_hash', '=', input.deviceHash)
      .where('refused_at', '>=', windowStart)
      .execute();
    if (deviceRows.length >= limit) {
      throw new AppError('payments.card_attempts_limited', 429);
    }
  }

  if (input.ipHash) {
    const ipRows = await platformDb
      .selectFrom('payments_card_attempt')
      .select(['id'])
      .where('ip_hash', '=', input.ipHash)
      .where('refused_at', '>=', windowStart)
      .execute();
    if (ipRows.length >= limit) {
      throw new AppError('payments.card_attempts_limited', 429);
    }
  }
}

async function defaultRecordRefusedCardAttempt(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: {
    readonly consumerId: string;
    readonly deviceHash?: string | null;
    readonly ipHash?: string | null;
    readonly now?: Date;
  },
): Promise<number> {
  const now = input.now ?? new Date();
  await platformDb
    .insertInto('payments_card_attempt')
    .values({
      id: generateId('att'),
      consumer_id: input.consumerId,
      device_hash: input.deviceHash ?? null,
      ip_hash: input.ipHash ?? null,
      refused_at: now,
    })
    .execute();

  const windowStart = new Date(now.getTime() - DEFAULT_CARD_ATTEMPT_WINDOW_MS);
  const rows = await platformDb
    .selectFrom('payments_card_attempt')
    .select(['id'])
    .where('consumer_id', '=', input.consumerId)
    .where('refused_at', '>=', windowStart)
    .execute();
  return rows.length;
}

async function defaultGetUsableSavedCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  consumerId: string,
  cardId: string,
  requiredConsent: 'purchase' | 'fee' | 'recurring',
  now: Date = new Date(),
): Promise<UsableSavedCardContract> {
  const row = await platformDb
    .selectFrom('payments_saved_card')
    .select([
      'id',
      'consumer_id',
      'psp_card_token',
      'brand',
      'last4',
      'exp_month',
      'exp_year',
      'consent_purchase_at',
      'consent_fee_at',
      'consent_recurring_at',
      'consent_recurring_revoked_at',
      'removed_at',
      'blocked_at',
    ])
    .where('id', '=', cardId)
    .where(ownedBy(consumerId))
    .executeTakeFirst();

  if (!row || row.removed_at !== null) {
    throw new AppError('platform.not_found', 404);
  }

  if (row.blocked_at !== null) {
    throw new AppError('payments.card_blocked', 422);
  }

  const expMonth = Number(row.exp_month);
  const expYear = Number(row.exp_year);
  if (isCardExpired(expMonth, expYear, now)) {
    throw new AppError('payments.card_expired', 422);
  }

  if (requiredConsent === 'purchase' && !row.consent_purchase_at) {
    throw new AppError('payments.card_consent_required', 422);
  }
  if (requiredConsent === 'fee' && !row.consent_fee_at) {
    throw new AppError('payments.card_consent_required', 422);
  }
  if (requiredConsent === 'recurring' && (!row.consent_recurring_at || row.consent_recurring_revoked_at)) {
    throw new AppError('payments.card_consent_required', 422);
  }

  return {
    cardId: String(row.id),
    pspCardToken: String(row.psp_card_token),
    brand: String(row.brand),
    last4: String(row.last4),
    expMonth,
    expYear,
  };
}

async function defaultSaveCard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  platformDb: Kysely<any>,
  input: SaveCardContractInput,
): Promise<SavedCardViewContract> {
  if (!input.consentPurchase) {
    throw new AppError('payments.card_consent_required', 422);
  }
  const now = input.now ?? new Date();
  const cardId = generateId('crd');
  await platformDb
    .insertInto('payments_saved_card')
    .values({
      id: cardId,
      ...savedCardOwner(input.consumerId),
      psp_card_token: input.pspCardToken,
      brand: input.brand,
      last4: input.last4,
      exp_month: input.expMonth,
      exp_year: input.expYear,
      consent_purchase_at: now,
      consent_fee_at: input.consentFee ? now : null,
      consent_recurring_at: input.consentRecurring ? now : null,
      consent_recurring_revoked_at: null,
      removed_at: null,
      blocked_at: null,
    })
    .execute();

  return {
    card_id: cardId,
    brand: input.brand,
    last4: input.last4,
    exp_month: input.expMonth,
    exp_year: input.expYear,
    is_expired: isCardExpired(input.expMonth, input.expYear, now),
  };
}

async function emitCardAttemptsLimitedEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDb: Kysely<any>,
  input: {
    readonly tenantId: string;
    readonly consumerId: string;
    readonly deviceHash?: string | null | undefined;
    readonly ipHash?: string | null | undefined;
    readonly correlationId: string;
    readonly now: Date;
    readonly count: number;
  },
): Promise<void> {
  try {
    await enqueue(tenantDb as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
      event_id: randomUUID(),
      event_type: 'payments.card_attempts.limited.v1',
      version: 1,
      tenant_id: input.tenantId,
      occurred_at: input.now.toISOString(),
      actor: { id: input.consumerId, type: 'user' },
      correlation_id: input.correlationId,
      data: {
        consumer_id: input.consumerId,
        device_hash: input.deviceHash ?? null,
        ip_hash: input.ipHash ?? null,
        refused_count: input.count,
        limit: DEFAULT_CARD_ATTEMPT_LIMIT,
        window_seconds: Math.floor(DEFAULT_CARD_ATTEMPT_WINDOW_MS / 1000),
      },
    });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (code !== 'ER_NO_SUCH_TABLE' && code !== 'ER_BAD_DB_ERROR') {
      throw err;
    }
  }
}

/**
 * Initiates an online checkout payment (Pix or credit card à vista) for an appointment (T028).
 */
export async function payAppointment(
  deps: CheckoutDeps,
  input: PayAppointmentInput,
): Promise<PayAppointmentResult> {
  // Defense-in-depth: never accept raw card PAN/CVV fields (REQ-PAG-003).
  const rawRecord = input as unknown as Record<string, unknown>;
  for (const forbidden of FORBIDDEN_CARD_FIELDS) {
    if (rawRecord[forbidden] !== undefined) {
      throw new AppError('platform.validation_failed', 422);
    }
  }

  const now = input.now ?? new Date();
  const onSiteFallbackAllowed = input.onSiteFallbackAllowed ?? true;

  // Feature flags: payments.enabled & payments.checkout_kill.
  if (deps.isPaymentsEnabled && !(await deps.isPaymentsEnabled())) {
    throw new AppError('payments.psp_unavailable', 503, {
      vars: { on_site_fallback_allowed: onSiteFallbackAllowed },
    });
  }
  if (deps.isCheckoutKillActive && (await deps.isCheckoutKillActive())) {
    throw new AppError('payments.psp_unavailable', 503, {
      vars: { on_site_fallback_allowed: onSiteFallbackAllowed },
    });
  }

  // Circuit breaker check (T066).
  deps.circuitBreaker?.assertAvailable(onSiteFallbackAllowed, now);

  if (!input.idempotencyKey || input.idempotencyKey.trim().length === 0) {
    throw new AppError('platform.validation_failed', 422);
  }
  if (input.amountCents < 0n) {
    throw new AppError('platform.validation_failed', 422);
  }

  const idempotencyStore = deps.idempotencyStore ?? createKyselyIdempotencyStore(deps.tenantDb);

  const idempotencyPayload = {
    appointmentId: input.appointmentId,
    businessId: input.businessId,
    consumerId: input.consumerId,
    amountCents: input.amountCents.toString(),
    method: input.method,
    cardToken: input.cardToken ?? null,
    savedCardId: input.savedCardId ?? null,
    saveCard: Boolean(input.saveCard),
  };

  const { body, replayed } = await withIdempotency<PayAppointmentResult>(
    idempotencyStore,
    input.idempotencyKey,
    idempotencyPayload,
    async () => {
      const paymentId = generateId('pmt');
      const dbMethod = input.method === 'card' ? 'credit_card' : 'pix';
      const kind = input.kind ?? 'full';
      const currency = input.currency ?? 'BRL';

      // Zero-value service: mark approved immediately without calling PSP or creating split (T028).
      if (input.amountCents === 0n) {
        await deps.tenantDb.transaction().execute(async (trx) => {
          await trx
            .insertInto('payments_payment')
            .values({
              id: paymentId,
              ...paymentAppointment(input.appointmentId),
              ...(input.branchId ? { branch_id: input.branchId } : {}),
              consumer_id: input.consumerId,
              kind,
              method: dbMethod,
              state: 'approved',
              amount_cents: '0',
              currency,
              psp_fee_cents: '0',
              idempotency_key: input.idempotencyKey,
              psp_payment_ref: null,
              last_psp_event_at: now,
              pix_expires_at: null,
              pix_qr_code: null,
              pix_copy_paste: null,
              saved_card_id: null,
              unknown_since: null,
            })
            .execute();

          if (deps.onPaymentPersisted) {
            await deps.onPaymentPersisted(trx, paymentId);
          }

          await enqueue(trx as never, PAYMENTS_DOMAIN, PAYMENTS_EXCHANGE, {
            event_id: randomUUID(),
            event_type: 'payments.payment.approved.v1',
            version: 1,
            tenant_id: input.tenantId,
            occurred_at: now.toISOString(),
            actor: { id: input.consumerId, type: 'user' },
            correlation_id: input.correlationId,
            data: {
              payment_id: paymentId,
              appointment_id: input.appointmentId,
              amount_cents: 0,
              psp_fee_cents: 0,
              currency,
              method: dbMethod,
            },
          });
        });

        return {
          status: 201,
          body: {
            payment_id: paymentId,
            state: 'approved',
            method: input.method,
            amount: { amount_cents: 0, currency },
            psp_payment_ref: null,
            saved_card_id: null,
          },
        };
      }

      // Payee gate: business must have an active payee for online payments (REQ-PAG-013).
      const onlineAllowed = await isOnlinePaymentAllowed(deps.tenantDb, input.businessId);
      if (!onlineAllowed) {
        throw new AppError('payments.online_not_allowed', 422, {
          vars: { on_site_fallback_allowed: true },
        });
      }

      // Unknown-state guard: block duplicate charge attempts while an unknown payment exists (T066).
      if (await hasUnknownPaymentForAppointment(deps.tenantDb, input.appointmentId)) {
        throw new AppError('payments.unknown_state_pending', 409);
      }

      let resolvedCardToken: string | undefined;
      let resolvedSavedCardId: string | null = input.savedCardId ?? null;
      let pixExpiresInSeconds: number | undefined;

      if (input.method === 'card') {
        const assertAllowed = deps.assertCardAttemptAllowed ?? defaultAssertCardAttemptAllowed;
        if (deps.platformDb && !input.merchantInitiated) {
          try {
            await assertAllowed(deps.platformDb, {
              consumerId: input.consumerId,
              deviceHash: input.deviceHash ?? null,
              ipHash: input.ipHash ?? null,
              now,
            });
          } catch (err) {
            if (err instanceof AppError && err.code === 'payments.card_attempts_limited') {
              await emitCardAttemptsLimitedEvent(deps.tenantDb, {
                tenantId: input.tenantId,
                consumerId: input.consumerId,
                deviceHash: input.deviceHash ?? null,
                ipHash: input.ipHash ?? null,
                correlationId: input.correlationId,
                now,
                count: DEFAULT_CARD_ATTEMPT_LIMIT + 1,
              });
            }
            throw err;
          }
        }

        if (input.savedCardId) {
          if (!deps.platformDb) {
            throw new AppError('platform.internal_error', 500);
          }
          const getSaved = deps.getUsableSavedCard ?? defaultGetUsableSavedCard;
          const usable = await getSaved(
            deps.platformDb,
            input.consumerId,
            input.savedCardId,
            input.merchantInitiated ? 'recurring' : 'purchase',
            now,
          );
          resolvedCardToken = usable.pspCardToken;
        } else {
          if (!input.cardToken || input.cardToken.trim().length === 0) {
            throw new AppError('platform.validation_failed', 422);
          }
          resolvedCardToken = input.cardToken;
        }
      } else {
        // Pix TTL: min(remaining hold duration, 30 min = 1800s) (REQ-PAG-021).
        if (input.holdExpiresAt) {
          const remainingSec = Math.floor((input.holdExpiresAt.getTime() - now.getTime()) / 1000);
          if (remainingSec <= 0) {
            throw new AppError('payments.hold_expired', 422);
          }
          pixExpiresInSeconds = Math.min(remainingSec, MAX_PIX_TTL_SECONDS);
        } else {
          pixExpiresInSeconds = MAX_PIX_TTL_SECONDS;
        }
      }

      // Call PSP provider.
      let pspResult;
      try {
        pspResult = await deps.provider.createPayment({
          idempotencyKey: input.idempotencyKey,
          amountCents: money(input.amountCents),
          method: dbMethod,
          ...(resolvedCardToken !== undefined ? { cardToken: resolvedCardToken } : {}),
          ...(pixExpiresInSeconds !== undefined ? { pixExpiresInSeconds } : {}),
          ...(input.merchantInitiated ? { merchantInitiated: true } : {}),
          splits: input.splits ?? [],
        });
        deps.circuitBreaker?.recordSuccess();
      } catch (err) {
        if (err instanceof PspTimeoutError) {
          // Persist state = 'unknown' so reconciliation job can resolve without double charging (T066).
          await deps.tenantDb
            .insertInto('payments_payment')
            .values({
              id: paymentId,
              ...paymentAppointment(input.appointmentId),
              ...(input.branchId ? { branch_id: input.branchId } : {}),
              consumer_id: input.consumerId,
              kind,
              method: dbMethod,
              state: 'unknown',
              amount_cents: input.amountCents.toString(),
              currency,
              psp_fee_cents: '0',
              idempotency_key: input.idempotencyKey,
              psp_payment_ref: null,
              last_psp_event_at: null,
              pix_expires_at: null,
              pix_qr_code: null,
              pix_copy_paste: null,
              saved_card_id: resolvedSavedCardId,
              unknown_since: now,
            })
            .execute();

          if (input.splitInput) {
            await savePaymentSplitContext(deps.tenantDb, paymentId, input.splitInput);
          }

          if (deps.onPaymentPersisted) {
            await deps.onPaymentPersisted(deps.tenantDb, paymentId);
          }

          return {
            status: 201,
            body: {
              payment_id: paymentId,
              state: 'unknown',
              method: input.method,
              amount: { amount_cents: Number(input.amountCents), currency },
              psp_payment_ref: null,
              saved_card_id: resolvedSavedCardId,
            },
          };
        }

        if (err instanceof PspUnavailableError) {
          deps.circuitBreaker?.recordFailure(now);
          throw new AppError('payments.psp_unavailable', 503, {
            vars: { on_site_fallback_allowed: onSiteFallbackAllowed },
          });
        }

        throw err;
      }

      // Refused card payment: persist refused, record attempt for 5/h limiter (REQ-PAG-025).
      if (pspResult.status === 'refused') {
        await deps.tenantDb
          .insertInto('payments_payment')
          .values({
            id: paymentId,
            ...paymentAppointment(input.appointmentId),
            ...(input.branchId ? { branch_id: input.branchId } : {}),
            consumer_id: input.consumerId,
            kind,
            method: dbMethod,
            state: 'refused',
            amount_cents: input.amountCents.toString(),
            currency,
            psp_fee_cents: '0',
            idempotency_key: input.idempotencyKey,
            psp_payment_ref: pspResult.pspPaymentRef,
            last_psp_event_at: now,
            pix_expires_at: null,
            pix_qr_code: null,
            pix_copy_paste: null,
            saved_card_id: resolvedSavedCardId,
            unknown_since: null,
          })
          .execute();

        if (input.method === 'card' && deps.platformDb && !input.merchantInitiated) {
          const recordRefused = deps.recordRefusedCardAttempt ?? defaultRecordRefusedCardAttempt;
          const refusedCount = await recordRefused(deps.platformDb, {
            consumerId: input.consumerId,
            deviceHash: input.deviceHash ?? null,
            ipHash: input.ipHash ?? null,
            now,
          });
          if (refusedCount > DEFAULT_CARD_ATTEMPT_LIMIT) {
            await emitCardAttemptsLimitedEvent(deps.tenantDb, {
              tenantId: input.tenantId,
              consumerId: input.consumerId,
              deviceHash: input.deviceHash ?? null,
              ipHash: input.ipHash ?? null,
              correlationId: input.correlationId,
              now,
              count: refusedCount,
            });
          }
        }

        return {
          status: 201,
          body: {
            payment_id: paymentId,
            state: 'failed',
            method: input.method,
            amount: { amount_cents: Number(input.amountCents), currency },
            psp_payment_ref: pspResult.pspPaymentRef,
            saved_card_id: resolvedSavedCardId,
          },
        };
      }

      // Save card if requested with explicit purchase consent (REQ-PAG-024).
      if (
        input.method === 'card' &&
        input.saveCard === true &&
        !input.savedCardId &&
        resolvedCardToken &&
        deps.platformDb
      ) {
        const doSaveCard = deps.saveCard ?? defaultSaveCard;
        const saved = await doSaveCard(deps.platformDb, {
          consumerId: input.consumerId,
          pspCardToken: resolvedCardToken,
          brand: input.cardMetadata?.brand ?? 'unknown',
          last4: input.cardMetadata?.last4 ?? '0000',
          expMonth: input.cardMetadata?.expMonth ?? 12,
          expYear: input.cardMetadata?.expYear ?? now.getUTCFullYear() + 3,
          consentPurchase: input.consentPurchase ?? true,
          consentFee: Boolean(input.consentFeeOnSavedCard),
          consentRecurring: Boolean(input.consentRecurring),
          now,
        });
        resolvedSavedCardId = saved.card_id;
      }

      // Cap Pix expiresAt to now + pixExpiresInSeconds so PSP can never exceed hold / 30 min.
      const maxPixExpiresAt =
        pixExpiresInSeconds !== undefined ? new Date(now.getTime() + pixExpiresInSeconds * 1000) : null;
      const pixExpiresAt =
        input.method === 'pix'
          ? pspResult.expiresAt && maxPixExpiresAt
            ? new Date(Math.min(pspResult.expiresAt.getTime(), maxPixExpiresAt.getTime()))
            : (pspResult.expiresAt ?? maxPixExpiresAt)
          : null;

      await deps.tenantDb
        .insertInto('payments_payment')
        .values({
          id: paymentId,
          ...paymentAppointment(input.appointmentId),
          ...(input.branchId ? { branch_id: input.branchId } : {}),
          consumer_id: input.consumerId,
          kind,
          method: dbMethod,
          state: 'pending',
          amount_cents: input.amountCents.toString(),
          currency,
          psp_fee_cents: (pspResult.pspFeeCents?.cents ?? 0n).toString(),
          idempotency_key: input.idempotencyKey,
          psp_payment_ref: pspResult.pspPaymentRef,
          last_psp_event_at: null,
          pix_expires_at: pixExpiresAt,
          pix_qr_code: pspResult.pixQrCode ?? null,
          pix_copy_paste: pspResult.pixCopyPaste ?? null,
          saved_card_id: resolvedSavedCardId,
          unknown_since: null,
        })
        .execute();

      if (input.splitInput) {
        await savePaymentSplitContext(deps.tenantDb, paymentId, input.splitInput);
      }

      if (deps.onPaymentPersisted) {
        await deps.onPaymentPersisted(deps.tenantDb, paymentId);
      }

      let finalState: PayAppointmentResult['state'] = 'pending';

      // Synchronous approval (credit card): run approval handler to settle split/journal/outbox.
      if (pspResult.status === 'approved') {
        const approvalOutcome = await handlePaymentApproved(
          {
            tenantDb: deps.tenantDb,
            provider: deps.provider,
            ...(deps.isAppointmentExpired ? { isAppointmentExpired: deps.isAppointmentExpired } : {}),
            ...(deps.buildAndPersistSplit ? { buildAndPersistSplit: deps.buildAndPersistSplit } : {}),
            ...(deps.persistJournalEntry ? { persistJournalEntry: deps.persistJournalEntry } : {}),
          },
          {
            tenantId: input.tenantId,
            paymentId,
            pspPaymentRef: pspResult.pspPaymentRef,
            pspFeeCents: pspResult.pspFeeCents?.cents ?? 0n,
            occurredAt: now,
            correlationId: input.correlationId,
            ...(input.splitInput ? { splitInput: input.splitInput } : {}),
          },
        );
        finalState = approvalOutcome.outcome === 'late_refunded' ? 'refunded' : 'approved';
      }

      const resultBody: PayAppointmentResult = {
        payment_id: paymentId,
        state: finalState,
        method: input.method,
        amount: { amount_cents: Number(input.amountCents), currency },
        ...(input.method === 'pix' && pixExpiresAt
          ? {
              pix: {
                qr_code_svg: pspResult.pixQrCode ?? '',
                copy_paste: pspResult.pixCopyPaste ?? '',
                expires_at: pixExpiresAt.toISOString(),
              },
            }
          : {}),
        psp_payment_ref: pspResult.pspPaymentRef,
        saved_card_id: resolvedSavedCardId,
      };

      return { status: 201, body: resultBody };
    },
  );

  return replayed ? { ...body, replayed: true } : body;
}

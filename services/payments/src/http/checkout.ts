import { createHash, randomUUID } from 'node:crypto';
import { PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { assertCardAttemptAllowed, recordRefusedCardAttempt } from '../checkout/attempt-limit.ts';
import {
  getUsableSavedCard,
  grantRecurringConsent,
  listSavedCards,
  removeSavedCard,
  revokeRecurringConsent,
} from '../checkout/cards.ts';
import { splitPlanInputFor } from '../checkout/commission.ts';
import { payAppointment as runPayAppointment } from '../checkout/checkout.ts';
import { resolveCheckoutSplitPlan } from '../checkout/split-context.ts';
import type { PspCircuitBreaker } from '../checkout/unknown-state.ts';
import { checkoutTotal } from '../metrics.ts';
import type { SchedulingPort } from '../clients/scheduling.ts';
import { healthLookup, type TenancyVerticalPort } from '../clients/tenancy.ts';
import { commissionQuoteLookup, type WorkforceCommissionPort } from '../clients/workforce.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { createKyselyIdempotencyStore } from '../webhooks/kysely-stores.ts';
import { hashRequestPayload } from '../webhooks/receiver.ts';

const payAppointmentParamsSchema = z.object({
  appointment_id: z.uuid(),
});

const payAppointmentBodySchema = z
  .strictObject({
    method: z.enum(['pix', 'card']),
    card_token: z.string().min(1).max(256).optional(),
    saved_card_id: z.string().min(1).max(64).optional(),
    save_card: z.boolean().optional(),
    consent_fee_on_saved_card: z.boolean().optional(),
    consent_recurring: z.boolean().optional(),
    card_metadata: z
      .strictObject({
        brand: z.string().min(1).max(32),
        last4: z.string().regex(/^\d{4}$/),
        exp_month: z.number().int().min(1).max(12),
        exp_year: z.number().int().min(2020).max(2100),
      })
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (val.method === 'card' && !val.card_token && !val.saved_card_id) {
      ctx.addIssue({
        code: 'custom',
        message: 'card_token or saved_card_id is required for card payments',
        path: ['card_token'],
      });
    }
  });

const removeCardParamsSchema = z.object({
  card_id: z.string().min(1).max(64),
});

export interface PaymentHttpResponse {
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
  readonly method: string;
  readonly amount: {
    readonly amount_cents: ReturnType<typeof Number>;
    readonly currency: 'BRL';
  };
  readonly pix?: {
    readonly qr_code_svg?: string | undefined;
    readonly copy_paste?: string | undefined;
    readonly expires_at?: string | undefined;
  } | undefined;
}

export interface PayAppointmentHttpInput {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly appointmentId: string;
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
  readonly requestId: string;
  readonly correlationId: string;
}

export interface CheckoutRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
  readonly payAppointment?: ((input: PayAppointmentHttpInput) => Promise<PaymentHttpResponse>) | undefined;
  /**
   * Contexto do agendamento na 009 (T028): com ele, o checkout cobra o valor do agendamento e grava o
   * pagamento. O plugin sempre o liga; sem ele (testes de contrato da rota), vale o caminho mínimo abaixo.
   */
  readonly scheduling?: SchedulingPort | undefined;
  /** Vertical do negócio na 005 (REQ-PAG-046). O plugin sempre a liga fora de testes. */
  readonly tenancy?: TenancyVerticalPort | undefined;
  /** Cotação real de comissão na 007 (T023 / D17 / D68). */
  readonly workforceCommission?: WorkforceCommissionPort | undefined;
  /**
   * Resolução server-side de tenant para rotas do consumidor sem `{slug}` no caminho (T091).
   * A credencial do consumidor não traz `tid` atrás do gateway; nunca confia em `tenant_id` do cliente.
   */
  readonly resolveTenantByAppointmentId?: ((consumerId: string, appointmentId: string) => Promise<string | undefined>) | undefined;
}

/**
 * Checkout do agendamento (T028; REQ-PAG-020/021): lê na 009 o dono, a filial, o estado e o valor a cobrar
 * (sinal congelado pela política da 010 ou valor cheio) e cobra pelo `payAppointment`, que grava o pagamento
 * com idempotência, confere o recebedor ativo e limita o Pix ao prazo da reserva.
 */
async function checkoutFromAppointment(
  opts: CheckoutRouteOptions,
  scheduling: SchedulingPort,
  input: PayAppointmentHttpInput,
): Promise<PaymentHttpResponse> {
  const ctx = await scheduling.getPaymentContext(input.tenantId, input.appointmentId);
  // Agendamento de outro consumidor responde como inexistente (isolamento, REQ-PAG-080).
  if (!ctx || ctx.consumer_id !== input.consumerId) throw new AppError('payments.not_found', 404);

  const tenantDb = opts.tenantDb(input.tenantId);

  // Antes de recusar pelo estado (ex.: já CONFIRMADO após pagamento aprovado), confere a Idempotency-Key.
  // Só devolve a resposta guardada se consumidor, agendamento e pedido forem exatamente os mesmos.
  if (ctx.state !== 'PENDENTE_PAGAMENTO') {
    const idempotencyStore = createKyselyIdempotencyStore(tenantDb);
    const existing = await idempotencyStore.get(input.idempotencyKey);
    if (existing) {
      const idempotencyPayload = {
        appointmentId: input.appointmentId,
        businessId: ctx.business_id,
        consumerId: input.consumerId,
        amountCents: BigInt(ctx.amount_due_cents).toString(),
        method: input.method,
        cardToken: input.cardToken ?? null,
        savedCardId: input.savedCardId ?? null,
        saveCard: Boolean(input.saveCard),
      };
      if (existing.requestHash !== hashRequestPayload(idempotencyPayload)) {
        throw new AppError('payments.idempotency_conflict', 409);
      }
      const saved = existing.responseBody as PaymentHttpResponse;
      return {
        payment_id: saved.payment_id,
        state: saved.state,
        method: input.method,
        amount: saved.amount,
        ...(saved.pix ? { pix: saved.pix } : {}),
      };
    }
    throw new AppError('payments.appointment_not_payable', 409);
  }
  const splitPlan = await resolveCheckoutSplitPlan(
    {
      tenantDb,
      platformDb: opts.platformDb,
      isHealthBusiness: healthLookup(opts.tenancy, input.tenantId),
      quoteCommission: commissionQuoteLookup(opts.workforceCommission, input.tenantId),
    },
    splitPlanInputFor(ctx, ctx.amount_due_cents),
  );

  const result = await runPayAppointment(
    {
      tenantDb,
      platformDb: opts.platformDb,
      provider: opts.provider,
      ...(opts.circuitBreaker ? { circuitBreaker: opts.circuitBreaker } : {}),
      buildAndPersistSplit,
    },
    {
      tenantId: input.tenantId,
      appointmentId: input.appointmentId,
      businessId: ctx.business_id,
      branchId: ctx.branch_id,
      consumerId: input.consumerId,
      idempotencyKey: input.idempotencyKey,
      amountCents: ctx.amount_due_cents,
      kind: ctx.charge_kind,
      method: input.method,
      ...(input.cardToken !== undefined ? { cardToken: input.cardToken } : {}),
      ...(input.savedCardId !== undefined ? { savedCardId: input.savedCardId } : {}),
      ...(input.saveCard !== undefined ? { saveCard: input.saveCard } : {}),
      ...(input.consentFeeOnSavedCard !== undefined ? { consentFeeOnSavedCard: input.consentFeeOnSavedCard } : {}),
      ...(input.consentRecurring !== undefined ? { consentRecurring: input.consentRecurring } : {}),
      ...(input.cardMetadata !== undefined ? { cardMetadata: input.cardMetadata } : {}),
      ...(ctx.hold_expires_at ? { holdExpiresAt: new Date(ctx.hold_expires_at) } : {}),
      ...(splitPlan ? { splits: splitPlan.pspSplits, splitInput: splitPlan.splitInput } : {}),
      deviceHash: input.deviceHash ?? null,
      ipHash: input.ipHash ?? null,
      correlationId: input.correlationId,
    },
  );
  return {
    payment_id: result.payment_id,
    state: result.state,
    method: input.method,
    amount: result.amount,
    ...(result.pix ? { pix: result.pix } : {}),
  };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function requireConsumerActor(
  req: FastifyRequest,
  gatewayToken: string | undefined,
  requireTenant: boolean,
): {
  readonly consumerId: string;
  readonly tenantId: string | undefined;
  readonly requestId: string;
  readonly correlationId: string;
  readonly ipHash: string | null;
  readonly deviceHash: string | null;
} {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  if (actor.kind !== 'consumer' || !roles.includes('consumer')) {
    throw new AppError('platform.forbidden', 403);
  }
  const headerTenantId = trustedTenant(req.headers, gatewayToken);
  if (headerTenantId && actor.tenant_id && actor.tenant_id !== headerTenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const tenantId = headerTenantId ?? actor.tenant_id;
  if (requireTenant && !tenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
  const corrId = typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;
  const deviceId = typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'] : undefined;
  return {
    consumerId: actor.subject_id,
    tenantId,
    requestId: reqId,
    correlationId: corrId,
    ipHash: req.ip ? sha256Hex(req.ip) : null,
    deviceHash: deviceId ? sha256Hex(deviceId) : null,
  };
}

async function defaultPayAppointment(
  opts: CheckoutRouteOptions,
  input: PayAppointmentHttpInput,
): Promise<PaymentHttpResponse> {
  let cardToken = input.cardToken;

  if (input.method === 'card') {
    await assertCardAttemptAllowed(opts.platformDb, {
      consumerId: input.consumerId,
      deviceHash: input.deviceHash,
      ipHash: input.ipHash,
    });

    if (input.savedCardId) {
      const saved = await getUsableSavedCard(opts.platformDb, input.consumerId, input.savedCardId, 'purchase');
      cardToken = saved.pspCardToken;
    }
  }

  const amountCents = 1000n;
  const result = await opts.provider.createPayment({
    idempotencyKey: input.idempotencyKey,
    amountCents: money(amountCents),
    method: input.method === 'pix' ? 'pix' : 'credit_card',
    ...(cardToken !== undefined ? { cardToken } : {}),
    ...(input.method === 'pix' ? { pixExpiresInSeconds: 900 } : {}),
    splits: [],
  });

  if (input.method === 'card' && result.status === 'refused') {
    await recordRefusedCardAttempt(opts.platformDb, {
      consumerId: input.consumerId,
      deviceHash: input.deviceHash,
      ipHash: input.ipHash,
    });
  }

  const mappedState = result.status === 'refused' ? 'failed' : result.status;
  return {
    payment_id: randomUUID(),
    state: mappedState,
    method: input.method,
    amount: {
      amount_cents: Number(amountCents),
      currency: 'BRL',
    },
    ...(input.method === 'pix'
      ? {
          pix: {
            qr_code_svg: result.pixQrCode,
            copy_paste: result.pixCopyPaste,
            expires_at: result.expiresAt?.toISOString(),
          },
        }
      : {}),
  };
}

export function registerCheckoutRoutes(app: FastifyInstance, opts: CheckoutRouteOptions): void {
  app.post('/v1/consumer/appointments/:appointment_id/payments', async (req, reply) => {
    const actor = requireConsumerActor(req, opts.gatewayToken(), false);

    const idemKeyRaw = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemKeyRaw === 'string' ? idemKeyRaw.trim() : '';
    if (!idempotencyKey) {
      throw new AppError('platform.validation', 422);
    }

    const paramsParsed = payAppointmentParamsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const bodyParsed = payAppointmentBodySchema.safeParse(req.body);
    if (!bodyParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const tenantId =
      actor.tenantId ??
      (opts.resolveTenantByAppointmentId
        ? await opts.resolveTenantByAppointmentId(actor.consumerId, paramsParsed.data.appointment_id)
        : undefined);
    if (!tenantId) {
      throw new AppError(opts.resolveTenantByAppointmentId ? 'payments.not_found' : 'platform.unauthorized', opts.resolveTenantByAppointmentId ? 404 : 401);
    }

    if (opts.isPaymentsEnabled && !opts.isPaymentsEnabled(tenantId)) {
      throw new AppError('payments.disabled', 403);
    }
    if (opts.isCheckoutKillActive && opts.isCheckoutKillActive(tenantId)) {
      throw new AppError('payments.psp_unavailable', 503);
    }

    const body = bodyParsed.data;
    const callInput: PayAppointmentHttpInput = {
      tenantId,
      consumerId: actor.consumerId,
      appointmentId: paramsParsed.data.appointment_id,
      idempotencyKey,
      method: body.method,
      cardToken: body.card_token,
      savedCardId: body.saved_card_id,
      saveCard: body.save_card,
      consentFeeOnSavedCard: body.consent_fee_on_saved_card,
      consentRecurring: body.consent_recurring,
      cardMetadata: body.card_metadata
        ? {
            brand: body.card_metadata.brand,
            last4: body.card_metadata.last4,
            expMonth: body.card_metadata.exp_month,
            expYear: body.card_metadata.exp_year,
          }
        : undefined,
      deviceHash: actor.deviceHash,
      ipHash: actor.ipHash,
      requestId: actor.requestId,
      correlationId: actor.correlationId,
    };

    try {
      const payment = opts.payAppointment
        ? await opts.payAppointment(callInput)
        : opts.scheduling
          ? await checkoutFromAppointment(opts, opts.scheduling, callInput)
          : await defaultPayAppointment(opts, callInput);
      checkoutTotal.add(1, { method: body.method, result: String((payment as { state?: unknown }).state ?? 'unknown') });
      return reply.status(201).send(payment);
    } catch (err) {
      checkoutTotal.add(1, { method: body.method, result: 'error' });
      if (err instanceof PspUnavailableError) {
        throw new AppError('payments.psp_unavailable', 503);
      }
      throw err;
    }
  });

  app.get('/v1/consumer/cards', async (req) => {
    const actor = requireConsumerActor(req, opts.gatewayToken(), false);
    const cards = await listSavedCards(opts.platformDb, actor.consumerId);
    return { cards };
  });

  app.delete('/v1/consumer/cards/:card_id', async (req, reply) => {
    const actor = requireConsumerActor(req, opts.gatewayToken(), false);
    const paramsParsed = removeCardParamsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    await removeSavedCard(opts.platformDb, opts.provider, {
      consumerId: actor.consumerId,
      cardId: paramsParsed.data.card_id,
    });
    return reply.status(204).send();
  });

  // O cartão é do consumidor, não de um estabelecimento: a rota não exige tenant.
  app.post('/v1/consumer/cards/:card_id/grant-recurring-consent', async (req) => {
    const actor = requireConsumerActor(req, opts.gatewayToken(), false);
    const paramsParsed = removeCardParamsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const { consentRecurringAt } = await grantRecurringConsent(opts.platformDb, {
      consumerId: actor.consumerId,
      cardId: paramsParsed.data.card_id,
    });
    return { card_id: paramsParsed.data.card_id, consent: 'recurring', consent_recurring_at: consentRecurringAt };
  });

  app.post('/v1/consumer/cards/:card_id/revoke-recurring-consent', async (req, reply) => {
    const actor = requireConsumerActor(req, opts.gatewayToken(), false);
    const paramsParsed = removeCardParamsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    await revokeRecurringConsent(opts.platformDb, actor.tenantId ? opts.tenantDb(actor.tenantId) : undefined, {
      tenantId: actor.tenantId,
      consumerId: actor.consumerId,
      cardId: paramsParsed.data.card_id,
      correlationId: actor.correlationId,
    });
    return reply.status(200).send({
      card_id: paramsParsed.data.card_id,
      consent: 'recurring',
      revoked: true,
    });
  });
}

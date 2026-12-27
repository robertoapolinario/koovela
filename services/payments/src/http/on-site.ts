import { createHash } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import {
  createPaymentRequest,
  getPaymentRequest,
  payPaymentRequest,
} from '../checkout/payment-request.ts';
import type { PspCircuitBreaker } from '../checkout/unknown-state.ts';
import type { SchedulingPort } from '../clients/scheduling.ts';
import type { TenancyVerticalPort } from '../clients/tenancy.ts';
import type { WorkforceCommissionPort } from '../clients/workforce.ts';
import { recordOnSitePayment, voidOnSitePayment, type OnSiteActor } from '../on-site/on-site.ts';

const appointmentParamsSchema = z.object({ appointment_id: z.uuid() });
const paymentParamsSchema = z.object({ payment_id: z.string().min(1).max(64) });
const requestParamsSchema = z.object({ request_id: z.string().min(1).max(64) });

const recordOnSiteBodySchema = z.strictObject({
  method: z.enum(['on_site_cash', 'on_site_card_terminal', 'on_site_pix', 'on_site_other']),
  branch_id: z.uuid().optional(),
  amount: z.strictObject({
    amount_cents: z.number().int().positive(),
    currency: z.literal('BRL').default('BRL'),
  }),
});

const payPaymentRequestBodySchema = z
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

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const createPaymentRequestBodySchema = z.strictObject({
  appointment_id: z.uuid(),
  consumer_id: z.uuid().optional(),
  kind: z.enum(['remainder', 'difference']),
  amount: z.strictObject({
    amount_cents: z.number().int().positive(),
    currency: z.literal('BRL').default('BRL'),
  }),
});

function requireStaffActor(
  req: FastifyRequest,
  gatewayToken: string | undefined,
  allowedRoles: readonly string[],
): { readonly tenantId: string; readonly actor: OnSiteActor } {
  const actor = trustedActor(req.headers, gatewayToken);
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!actor || !tenantId || !actor.tenant_id || actor.tenant_id !== tenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  if (actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support')) {
    throw new AppError('platform.forbidden', 403);
  }
  const matchedRole = roles.find((r) => allowedRoles.includes(r));
  if (!matchedRole) {
    throw new AppError('platform.forbidden', 403);
  }
  const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
  const corrId = typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;
  return {
    tenantId,
    actor: {
      id: actor.subject_id,
      profile: matchedRole as OnSiteActor['profile'],
      ip: req.ip,
      requestId: reqId,
      correlationId: corrId,
    },
  };
}

function requireConsumerActor(
  req: FastifyRequest,
  gatewayToken: string | undefined,
): { readonly tenantId: string | undefined; readonly consumerId: string } {
  const actor = trustedActor(req.headers, gatewayToken);
  if (!actor) {
    throw new AppError('platform.unauthorized', 401);
  }
  const headerTenantId = trustedTenant(req.headers, gatewayToken);
  if (headerTenantId && actor.tenant_id && actor.tenant_id !== headerTenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  if (!roles.includes('consumer')) {
    throw new AppError('platform.forbidden', 403);
  }
  return { tenantId: headerTenantId ?? actor.tenant_id, consumerId: actor.subject_id };
}

export interface OnSiteRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly provider?: PaymentProvider | undefined;
  readonly scheduling?: SchedulingPort | undefined;
  readonly tenancy?: TenancyVerticalPort | undefined;
  readonly workforceCommission?: WorkforceCommissionPort | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
  readonly gatewayToken: () => string | undefined;
  /** Resolução server-side de tenant para pedidos de pagamento do consumidor sem `{slug}` (T091). */
  readonly resolveTenantByPaymentRequestId?: ((consumerId: string, requestId: string) => Promise<string | undefined>) | undefined;
}

export function registerOnSiteRoutes(app: FastifyInstance, opts: OnSiteRouteOptions): void {
  const staffRoles = ['owner', 'manager', 'receptionist', 'professional'] as const;
  const voidRoles = ['owner', 'manager', 'receptionist', 'professional', 'finance_ops'] as const;

  app.post('/v1/tenant/appointments/:appointment_id/on-site-payments', async (req, reply) => {
    const { tenantId, actor } = requireStaffActor(req, opts.gatewayToken(), staffRoles);
    const pParsed = appointmentParamsSchema.safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);

    const idemKey = req.headers['idempotency-key'];
    if (typeof idemKey !== 'string' || idemKey.trim().length === 0) {
      throw new AppError('platform.validation', 422);
    }

    const bParsed = recordOnSiteBodySchema.safeParse(req.body);
    if (!bParsed.success) throw new AppError('platform.validation', 422);

    let branchId: string | undefined = bParsed.data.branch_id;
    if (!branchId && opts.scheduling) {
      try {
        const ctx = await opts.scheduling.getPaymentContext(tenantId, pParsed.data.appointment_id);
        branchId = ctx?.branch_id;
      } catch {
        // Branch lookup is best-effort so reception on-site recording never blocks.
      }
    }

    const res = await recordOnSitePayment(opts.tenantDb(tenantId), {
      tenantId,
      appointmentId: pParsed.data.appointment_id,
      ...(branchId ? { branchId } : {}),
      idempotencyKey: idemKey.trim(),
      method: bParsed.data.method,
      amountCents: BigInt(bParsed.data.amount.amount_cents),
      actor,
    });
    return reply.status(201).send(res);
  });

  app.post('/v1/tenant/payments/:payment_id/void', async (req) => {
    const { tenantId, actor } = requireStaffActor(req, opts.gatewayToken(), voidRoles);
    const pParsed = paymentParamsSchema.safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);

    return voidOnSitePayment(opts.tenantDb(tenantId), {
      tenantId,
      paymentId: pParsed.data.payment_id,
      actor,
    });
  });

  app.post('/v1/tenant/payment-requests', async (req, reply) => {
    const { tenantId, actor } = requireStaffActor(req, opts.gatewayToken(), staffRoles);
    const bParsed = createPaymentRequestBodySchema.safeParse(req.body);
    if (!bParsed.success) throw new AppError('platform.validation', 422);

    const res = await createPaymentRequest(opts.tenantDb(tenantId), {
      tenantId,
      appointmentId: bParsed.data.appointment_id,
      consumerId: bParsed.data.consumer_id ?? null,
      kind: bParsed.data.kind,
      amountCents: BigInt(bParsed.data.amount.amount_cents),
      actor,
    });
    return reply.status(201).send(res);
  });

  app.get('/v1/consumer/payment-requests/:request_id', async (req) => {
    const actor = requireConsumerActor(req, opts.gatewayToken());
    const pParsed = requestParamsSchema.safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);

    const tenantId =
      actor.tenantId ??
      (opts.resolveTenantByPaymentRequestId
        ? await opts.resolveTenantByPaymentRequestId(actor.consumerId, pParsed.data.request_id)
        : undefined);
    if (!tenantId) {
      throw new AppError(opts.resolveTenantByPaymentRequestId ? 'payments.not_found' : 'platform.unauthorized', opts.resolveTenantByPaymentRequestId ? 404 : 401);
    }

    return getPaymentRequest(opts.tenantDb(tenantId), {
      requestId: pParsed.data.request_id,
      consumerId: actor.consumerId,
    });
  });

  app.post('/v1/consumer/payment-requests/:request_id/payments', async (req, reply) => {
    const actor = requireConsumerActor(req, opts.gatewayToken());

    const idemKeyRaw = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemKeyRaw === 'string' ? idemKeyRaw.trim() : '';
    if (!idempotencyKey) {
      throw new AppError('platform.validation', 422);
    }

    const pParsed = requestParamsSchema.safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);

    const bParsed = payPaymentRequestBodySchema.safeParse(req.body);
    if (!bParsed.success) throw new AppError('platform.validation', 422);

    const tenantId =
      actor.tenantId ??
      (opts.resolveTenantByPaymentRequestId
        ? await opts.resolveTenantByPaymentRequestId(actor.consumerId, pParsed.data.request_id)
        : undefined);
    if (!tenantId) {
      throw new AppError(opts.resolveTenantByPaymentRequestId ? 'payments.not_found' : 'platform.unauthorized', opts.resolveTenantByPaymentRequestId ? 404 : 401);
    }

    if (opts.isPaymentsEnabled && !opts.isPaymentsEnabled(tenantId)) {
      throw new AppError('payments.disabled', 403);
    }
    if (opts.isCheckoutKillActive && opts.isCheckoutKillActive(tenantId)) {
      throw new AppError('payments.psp_unavailable', 503);
    }

    if (!opts.provider) {
      throw new AppError('platform.dependency_unavailable', 503);
    }

    const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
    const corrId = typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;
    const deviceId = typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'] : undefined;
    const body = bParsed.data;

    try {
      const payment = await payPaymentRequest(
        {
          tenantDb: opts.tenantDb(tenantId),
          ...(opts.platformDb ? { platformDb: opts.platformDb } : {}),
          provider: opts.provider,
          ...(opts.scheduling ? { scheduling: opts.scheduling } : {}),
          ...(opts.tenancy ? { tenancy: opts.tenancy } : {}),
          ...(opts.workforceCommission ? { workforceCommission: opts.workforceCommission } : {}),
          ...(opts.circuitBreaker ? { circuitBreaker: opts.circuitBreaker } : {}),
          ...(opts.isPaymentsEnabled ? { isPaymentsEnabled: opts.isPaymentsEnabled } : {}),
          ...(opts.isCheckoutKillActive ? { isCheckoutKillActive: opts.isCheckoutKillActive } : {}),
        },
        {
          tenantId,
          consumerId: actor.consumerId,
          requestId: pParsed.data.request_id,
          idempotencyKey,
          method: body.method,
          ...(body.card_token !== undefined ? { cardToken: body.card_token } : {}),
          ...(body.saved_card_id !== undefined ? { savedCardId: body.saved_card_id } : {}),
          ...(body.save_card !== undefined ? { saveCard: body.save_card } : {}),
          ...(body.consent_fee_on_saved_card !== undefined
            ? { consentFeeOnSavedCard: body.consent_fee_on_saved_card }
            : {}),
          ...(body.consent_recurring !== undefined ? { consentRecurring: body.consent_recurring } : {}),
          ...(body.card_metadata
            ? {
                cardMetadata: {
                  brand: body.card_metadata.brand,
                  last4: body.card_metadata.last4,
                  expMonth: body.card_metadata.exp_month,
                  expYear: body.card_metadata.exp_year,
                },
              }
            : {}),
          deviceHash: deviceId ? sha256Hex(deviceId) : null,
          ipHash: req.ip ? sha256Hex(req.ip) : null,
          correlationId: corrId,
        },
      );
      return reply.status(201).send(payment);
    } catch (err) {
      if (err instanceof PspUnavailableError) {
        throw new AppError('payments.psp_unavailable', 503);
      }
      throw err;
    }
  });
}

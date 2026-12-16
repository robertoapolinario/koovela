import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { createPaymentRequest, getPaymentRequest } from '../checkout/payment-request.ts';
import { recordOnSitePayment, voidOnSitePayment, type OnSiteActor } from '../on-site/on-site.ts';

const appointmentParamsSchema = z.object({ appointment_id: z.uuid() });
const paymentParamsSchema = z.object({ payment_id: z.string().min(1).max(64) });
const requestParamsSchema = z.object({ request_id: z.string().min(1).max(64) });

const recordOnSiteBodySchema = z.strictObject({
  method: z.enum(['on_site_cash', 'on_site_card_terminal', 'on_site_pix', 'on_site_other']),
  amount: z.strictObject({
    amount_cents: z.number().int().positive(),
    currency: z.literal('BRL').default('BRL'),
  }),
});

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

function requireConsumerActor(req: FastifyRequest, gatewayToken: string | undefined) {
  const actor = trustedActor(req.headers, gatewayToken);
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!actor || !tenantId || !actor.tenant_id || actor.tenant_id !== tenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  if (!roles.includes('consumer')) {
    throw new AppError('platform.forbidden', 403);
  }
  return { tenantId, consumerId: actor.subject_id };
}

export interface OnSiteRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  readonly gatewayToken: () => string | undefined;
}

export function registerOnSiteRoutes(app: FastifyInstance, opts: OnSiteRouteOptions): void {
  const staffRoles = ['owner', 'manager', 'receptionist', 'professional'] as const;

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

    const res = await recordOnSitePayment(opts.tenantDb(tenantId), {
      tenantId,
      appointmentId: pParsed.data.appointment_id,
      idempotencyKey: idemKey.trim(),
      method: bParsed.data.method,
      amountCents: BigInt(bParsed.data.amount.amount_cents),
      actor,
    });
    return reply.status(201).send(res);
  });

  app.post('/v1/tenant/payments/:payment_id/void', async (req) => {
    const { tenantId, actor } = requireStaffActor(req, opts.gatewayToken(), staffRoles);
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
    const { tenantId, consumerId } = requireConsumerActor(req, opts.gatewayToken());
    const pParsed = requestParamsSchema.safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);

    return getPaymentRequest(opts.tenantDb(tenantId), {
      requestId: pParsed.data.request_id,
      consumerId,
    });
  });
}

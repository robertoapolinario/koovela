import { AppError } from '@koovela/platform-errors';
import type { PaymentProvider } from '@koovela/platform-payments';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { listChargebacks } from '../chargebacks/chargebacks.ts';
import { executeManualRefund } from '../refunds/manual.ts';

const paymentParamsSchema = z.object({
  payment_id: z.string().min(1).max(64),
});

const manualRefundBodySchema = z.strictObject({
  tenant_id: z.uuid().optional(),
  amount: z.strictObject({
    amount_cents: z.number().int().positive(),
    currency: z.literal('BRL'),
  }),
  reason: z.string().trim().min(5),
});

const chargebacksQuerySchema = z.object({
  tenant_id: z.uuid(),
  state: z.enum(['opened', 'evidence_submitted', 'won', 'lost']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export interface RefundRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  readonly provider: PaymentProvider;
  readonly gatewayToken: () => string | undefined;
  readonly now?: (() => Date) | undefined;
}

export function registerRefundRoutes(app: FastifyInstance, opts: RefundRouteOptions): void {
  app.post('/v1/tenant/payments/:payment_id/refunds', async (req, reply) => {
    const gwToken = opts.gatewayToken();
    const actor = trustedActor(req.headers, gwToken);
    if (!actor) {
      throw new AppError('platform.unauthorized', 401);
    }

    const headerTenantId = trustedTenant(req.headers, gwToken);
    if (actor.tenant_id && headerTenantId && actor.tenant_id !== headerTenantId) {
      throw new AppError('platform.unauthorized', 401);
    }

    const roles = trustedRoles(req.headers, gwToken);
    const isSupportSession =
      actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');
    if (isSupportSession) {
      throw new AppError('authz.forbidden', 403);
    }

    const isFinanceOps = roles.includes('finance_ops');
    const isOwner = roles.includes('owner');
    if (!isFinanceOps && !isOwner) {
      throw new AppError('authz.forbidden', 403);
    }

    if (isOwner && !isFinanceOps) {
      if (!headerTenantId || !actor.tenant_id || actor.tenant_id !== headerTenantId) {
        throw new AppError('platform.unauthorized', 401);
      }
    }

    const now = opts.now ? opts.now() : new Date();
    const nowSec = Math.floor(now.getTime() / 1000);
    if (
      typeof actor.auth_time !== 'number' ||
      !Number.isFinite(actor.auth_time) ||
      nowSec - actor.auth_time > 300
    ) {
      throw new AppError('identity.step_up_required', 403);
    }

    const pParsed = paymentParamsSchema.safeParse(req.params);
    if (!pParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const idemRaw = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemRaw === 'string' ? idemRaw.trim() : '';
    if (!idempotencyKey) {
      throw new AppError('platform.validation', 422);
    }

    const bParsed = manualRefundBodySchema.safeParse(req.body);
    if (!bParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const profile: 'owner' | 'finance_ops' =
      isFinanceOps && actor.kind === 'platform_admin'
        ? 'finance_ops'
        : isOwner
          ? 'owner'
          : 'finance_ops';

    const tenantId =
      profile === 'finance_ops'
        ? (headerTenantId ?? bParsed.data.tenant_id)
        : headerTenantId;

    if (!tenantId) {
      throw new AppError('platform.validation', 422);
    }

    const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
    const corrId =
      typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;

    const res = await executeManualRefund(
      {
        tenantDb: opts.tenantDb(tenantId),
        provider: opts.provider,
        now: opts.now,
      },
      {
        tenantId,
        paymentId: pParsed.data.payment_id,
        amountCents: BigInt(bParsed.data.amount.amount_cents),
        reason: bParsed.data.reason,
        idempotencyKey,
        actor: {
          id: actor.subject_id,
          profile,
          authTime: actor.auth_time,
          isSupportSession: false,
          ip: req.ip,
          requestId: reqId,
          correlationId: corrId,
        },
      },
    );

    return reply.status(201).send(res);
  });

  app.get('/v1/admin/payments/chargebacks', async (req) => {
    const gwToken = opts.gatewayToken();
    const actor = trustedActor(req.headers, gwToken);
    if (!actor) {
      throw new AppError('platform.unauthorized', 401);
    }

    const roles = trustedRoles(req.headers, gwToken);
    if (
      actor.kind === 'support' ||
      Boolean(actor.support_session_id) ||
      !roles.includes('finance_ops')
    ) {
      throw new AppError('authz.forbidden', 403);
    }

    const qParsed = chargebacksQuerySchema.safeParse(req.query);
    if (!qParsed.success) {
      throw new AppError('platform.validation', 422);
    }

    const items = await listChargebacks(opts.tenantDb(qParsed.data.tenant_id), {
      state: qParsed.data.state,
      limit: qParsed.data.limit,
    });
    return { items };
  });
}

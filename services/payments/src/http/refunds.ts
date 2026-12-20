import { randomUUID } from 'node:crypto';
import { AppError, PlatformErrors, toProblem, type Translate } from '@koovela/platform-errors';
import { PspTimeoutError, PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { listChargebacks } from '../chargebacks/chargebacks.ts';
import { executeManualRefund } from '../refunds/manual.ts';

const PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  'errors.platform.unauthorized.title': 'Credencial ausente ou inválida',
  'errors.platform.unauthorized.detail': 'Envie a credencial de serviço válida.',
  'errors.platform.validation.title': 'Dados inválidos',
  'errors.platform.validation.detail': 'Confira os campos destacados.',
  'errors.platform.validation_failed.title': 'Dados inválidos',
  'errors.platform.validation_failed.detail': 'Confira os campos destacados.',
  'errors.platform.bad_request.title': 'Requisição inválida',
  'errors.platform.bad_request.detail': 'A requisição não pôde ser entendida.',
  'errors.platform.payload_too_large.title': 'Conteúdo grande demais',
  'errors.platform.payload_too_large.detail': 'Reduza o tamanho do envio.',
  'errors.platform.unsupported_media_type.title': 'Tipo de conteúdo não suportado',
  'errors.platform.unsupported_media_type.detail': 'Envie o conteúdo no formato esperado.',
  'errors.platform.internal_error.title': 'Erro interno',
  'errors.platform.internal_error.detail': 'Algo deu errado do nosso lado. Tente de novo em instantes.',
  'errors.authz.forbidden.title': 'Sem permissão',
  'errors.authz.forbidden.detail': 'Seu acesso não permite esta ação.',
  'errors.identity.step_up_required.title': 'Confirme que é você',
  'errors.identity.step_up_required.detail': 'Esta ação pede uma autenticação recente. Entre de novo e tente outra vez.',
  'errors.payments.not_found.title': 'Pagamento não encontrado',
  'errors.payments.not_found.detail': 'Não foi possível localizar o pagamento informado neste estabelecimento.',
  'errors.payments.not_refundable.title': 'Pagamento não estornável',
  'errors.payments.not_refundable.detail': 'Este pagamento não pode ser estornado no estado ou meio atual.',
  'errors.payments.refund_exceeds_refundable.title': 'Valor acima do saldo estornável',
  'errors.payments.refund_exceeds_refundable.detail': 'O valor solicitado excede o saldo ainda disponível para estorno.',
  'errors.payments.idempotency_conflict.title': 'Conflito de idempotência',
  'errors.payments.idempotency_conflict.detail': 'A chave de idempotência já foi utilizada para outro pagamento ou valor.',
  'errors.payments.psp_unavailable.title': 'Provedor de pagamento indisponível',
  'errors.payments.psp_unavailable.detail': 'Não foi possível comunicar com o processador de pagamentos agora. Tente em instantes.',
  'errors.payments.psp_timeout.title': 'Tempo esgotado no provedor',
  'errors.payments.psp_timeout.detail': 'O processador de pagamentos demorou para responder. Tente novamente com a mesma chave de idempotência.',
};

const translateProblem: Translate = (key) => PROBLEM_MESSAGES[key] ?? key;

const STEP_UP_MAX_AGE_SECONDS = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeUuid(raw: unknown, fallback?: string): string {
  if (typeof raw === 'string' && UUID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return fallback ?? randomUUID();
}

const paymentParamsSchema = z.object({
  payment_id: z.string().min(1).max(64),
});

const adminTenantQuerySchema = z.object({
  tenant_id: z.uuid(),
});

const manualRefundBodySchema = z.strictObject({
  amount: z.strictObject({
    amount_cents: z.number().int().positive(),
    currency: z.literal('BRL'),
  }),
  reason: z.string().trim().min(5).max(500),
});

const chargebacksQuerySchema = z.object({
  tenant_id: z.uuid(),
  state: z.enum(['opened', 'evidence_submitted', 'won', 'lost']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const tenantChargebacksQuerySchema = z.object({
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

function parseManualRefundRequest(req: FastifyRequest) {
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

  const requestId = normalizeUuid(req.headers['x-request-id'] ?? req.id);
  const correlationId = normalizeUuid(req.headers['x-correlation-id'], requestId);

  return {
    paymentId: pParsed.data.payment_id,
    idempotencyKey,
    amountCents: BigInt(bParsed.data.amount.amount_cents),
    reason: bParsed.data.reason,
    requestId,
    correlationId,
  };
}

function assertStepUpFresh(authTime: number, now: Date): void {
  const nowSec = Math.floor(now.getTime() / 1000);
  if (
    typeof authTime !== 'number' ||
    !Number.isFinite(authTime) ||
    nowSec - authTime > STEP_UP_MAX_AGE_SECONDS
  ) {
    throw new AppError('identity.step_up_required', 403);
  }
}

async function runManualRefundMapped(
  opts: RefundRouteOptions,
  params: Parameters<typeof executeManualRefund>[1],
) {
  try {
    return await executeManualRefund(
      {
        tenantDb: opts.tenantDb(params.tenantId),
        provider: opts.provider,
        now: opts.now,
      },
      params,
    );
  } catch (err) {
    if (err instanceof PspUnavailableError) {
      throw new AppError('payments.psp_unavailable', 503, { cause: err });
    }
    if (err instanceof PspTimeoutError) {
      throw new AppError('payments.psp_timeout', 504, { cause: err });
    }
    throw err;
  }
}

export function registerRefundRoutes(app: FastifyInstance, opts: RefundRouteOptions): void {
  void app.register(async (scoped) => {
    scoped.setErrorHandler((err, req, reply) => {
      const path = req.url.split('?')[0] ?? '/';
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      const appErr =
        err instanceof AppError
          ? err
          : status >= 400 && status < 500
            ? PlatformErrors.clientError(status)
            : PlatformErrors.internal();
      if (appErr.status >= 500) req.log.error({ err }, 'erro no payments');
      const requestId = normalizeUuid(req.headers['x-request-id'] ?? req.id);
      void reply
        .status(appErr.status)
        .type('application/problem+json')
        .send(toProblem(appErr, requestId, translateProblem, path));
    });

    scoped.post('/v1/tenant/payments/:payment_id/refunds', async (req, reply) => {
      const gwToken = opts.gatewayToken();
      const actor = trustedActor(req.headers, gwToken);
      if (!actor) {
        throw new AppError('platform.unauthorized', 401);
      }

      const headerTenantId = trustedTenant(req.headers, gwToken);
      const roles = trustedRoles(req.headers, gwToken);
      const isSupportSession =
        actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');

      if (isSupportSession || actor.kind === 'platform_admin' || !roles.includes('owner')) {
        throw new AppError('authz.forbidden', 403);
      }

      if (!headerTenantId || !actor.tenant_id || actor.tenant_id !== headerTenantId) {
        throw new AppError('platform.unauthorized', 401);
      }

      const now = opts.now ? opts.now() : new Date();
      assertStepUpFresh(actor.auth_time, now);

      const parsed = parseManualRefundRequest(req);
      const res = await runManualRefundMapped(opts, {
        tenantId: headerTenantId,
        paymentId: parsed.paymentId,
        amountCents: parsed.amountCents,
        reason: parsed.reason,
        idempotencyKey: parsed.idempotencyKey,
        actor: {
          id: actor.subject_id,
          profile: 'owner',
          authTime: actor.auth_time,
          isSupportSession: false,
          ip: req.ip,
          requestId: parsed.requestId,
          correlationId: parsed.correlationId,
        },
      });

      return reply.status(201).send(res);
    });

    scoped.post('/v1/admin/payments/:payment_id/refunds', async (req, reply) => {
      const gwToken = opts.gatewayToken();
      const actor = trustedActor(req.headers, gwToken);
      if (!actor) {
        throw new AppError('platform.unauthorized', 401);
      }

      const roles = trustedRoles(req.headers, gwToken);
      const isSupportSession =
        actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');

      if (isSupportSession || actor.kind !== 'platform_admin' || !roles.includes('finance_ops')) {
        throw new AppError('authz.forbidden', 403);
      }

      const now = opts.now ? opts.now() : new Date();
      assertStepUpFresh(actor.auth_time, now);

      const qParsed = adminTenantQuerySchema.safeParse(req.query);
      if (!qParsed.success) {
        throw new AppError('platform.validation', 422);
      }

      const parsed = parseManualRefundRequest(req);
      const res = await runManualRefundMapped(opts, {
        tenantId: qParsed.data.tenant_id,
        paymentId: parsed.paymentId,
        amountCents: parsed.amountCents,
        reason: parsed.reason,
        idempotencyKey: parsed.idempotencyKey,
        actor: {
          id: actor.subject_id,
          profile: 'finance_ops',
          authTime: actor.auth_time,
          isSupportSession: false,
          ip: req.ip,
          requestId: parsed.requestId,
          correlationId: parsed.correlationId,
        },
      });

      return reply.status(201).send(res);
    });

    scoped.get('/v1/admin/payments/chargebacks', async (req) => {
      const gwToken = opts.gatewayToken();
      const actor = trustedActor(req.headers, gwToken);
      if (!actor) {
        throw new AppError('platform.unauthorized', 401);
      }

      const roles = trustedRoles(req.headers, gwToken);
      const isSupportSession =
        actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');

      if (isSupportSession || actor.kind !== 'platform_admin' || !roles.includes('finance_ops')) {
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

    scoped.get('/v1/tenant/chargebacks', async (req) => {
      const gwToken = opts.gatewayToken();
      const actor = trustedActor(req.headers, gwToken);
      if (!actor) {
        throw new AppError('platform.unauthorized', 401);
      }

      const headerTenantId = trustedTenant(req.headers, gwToken);
      const roles = trustedRoles(req.headers, gwToken);
      const isSupportSession =
        actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');

      if (
        isSupportSession ||
        (!roles.includes('owner') && !roles.includes('finance_ops'))
      ) {
        throw new AppError('authz.forbidden', 403);
      }

      if (!headerTenantId || !actor.tenant_id || actor.tenant_id !== headerTenantId) {
        throw new AppError('platform.unauthorized', 401);
      }

      const qParsed = tenantChargebacksQuerySchema.safeParse(req.query);
      if (!qParsed.success) {
        throw new AppError('platform.validation', 422);
      }

      const items = await listChargebacks(opts.tenantDb(headerTenantId), {
        state: qParsed.data.state,
        limit: qParsed.data.limit,
      });
      return { items };
    });
  });
}

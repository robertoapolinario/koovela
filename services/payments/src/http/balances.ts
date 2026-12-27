import { createHash } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { trustedActor, trustedBranchScope, trustedRoles, trustedTenant, TENANT_HEADER } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { applyBalanceOp, listConsumerBalances, type BalanceOpInput, type BalanceState } from '../balances/ledger.ts';
import { buyPackage as runBuyPackage } from '../balances/purchase.ts';
import type { PspCircuitBreaker } from '../checkout/unknown-state.ts';
import type { CatalogPackagePort } from '../clients/catalog.ts';
import type { TenancyVerticalPort } from '../clients/tenancy.ts';
import { checkoutTotal } from '../metrics.ts';
import { parse, requireService } from './internal.ts';

export interface BuyPackageHttpInput {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly packageId: string;
  readonly branchId?: string | undefined;
  readonly idempotencyKey: string;
  readonly method: 'pix' | 'card';
  readonly cardToken?: string | undefined;
  readonly savedCardId?: string | undefined;
  readonly saveCard?: boolean | undefined;
  readonly consentFeeOnSavedCard?: boolean | undefined;
  readonly deviceHash?: string | null | undefined;
  readonly ipHash?: string | null | undefined;
  readonly correlationId: string;
}

export interface BuyPackageHttpResponse {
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
  } | undefined;
  readonly credited_account_id?: string | null | undefined;
}

export interface BalanceRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly provider?: PaymentProvider | undefined;
  readonly catalog?: CatalogPackagePort | undefined;
  readonly tenancy?: TenancyVerticalPort | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
  /** Injeção para o teste de contrato; padrão: o livro de saldos no banco do tenant. */
  readonly ops?: BalanceOps | undefined;
  readonly buyPackage?: ((input: BuyPackageHttpInput) => Promise<BuyPackageHttpResponse>) | undefined;
  /** Resolução server-side de tenant para compra de pacote sem `{slug}` no caminho (T091). */
  readonly resolveTenantByPackageId?: ((packageId: string) => Promise<string | undefined>) | undefined;
}

export interface BalanceOps {
  apply(tenantId: string, input: BalanceOpInput): Promise<BalanceState>;
  listMine(tenantId: string, consumerId: string): Promise<readonly (BalanceState & { readonly scope_branch_id?: string | null | undefined })[]>;
}

export interface ConsentRouteOptions {
  readonly serviceToken: () => string | undefined;
  readonly findRecurringConsent: (consumerId: string) => Promise<{ saved_card_id: string; consent_recurring_at: string } | null>;
}

/** Os mesmos perfis de `scheduling.series.create` (013): quem cria a série escolhe o pacote. */
const STAFF_BALANCE_ROLES: readonly string[] = ['receptionist', 'manager', 'owner'];

const opParams = z.object({ account_id: z.uuid(), op: z.enum(['reserve', 'consume', 'release']) });
const opBody = z.strictObject({ appointment_id: z.uuid(), branch_id: z.uuid().optional(), consumer_id: z.uuid().optional() });
const idemHeader = z.string().min(8).max(128);
const buyPackageParams = z.object({ package_id: z.uuid() });
const buyPackageBody = z
  .strictObject({
    method: z.enum(['pix', 'card']),
    branch_id: z.uuid().optional(),
    card_token: z.string().min(1).max(256).optional(),
    saved_card_id: z.string().min(1).max(64).optional(),
    save_card: z.boolean().optional(),
    consent_fee_on_saved_card: z.boolean().optional(),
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

/**
 * Saldos de sessões (spec 012 US8, T056): `balanceOperation` interno para a 009 (reservar, consumir e
 * devolver) e `listMyBalances` do consumidor. A operação é idempotente por conta, tipo e agendamento
 * no próprio livro; a `Idempotency-Key` é exigida pelo contrato.
 */
export function registerBalanceRoutes(app: FastifyInstance, opts: BalanceRouteOptions): void {
  const ops: BalanceOps = opts.ops ?? {
    apply: (tenantId, input) => applyBalanceOp(opts.tenantDb(tenantId), input, { tenantId }),
    listMine: (tenantId, consumerId) => listConsumerBalances(opts.tenantDb(tenantId), consumerId),
  };
  app.post<{ Params: { account_id: string; op: string } }>('/v1/internal/payments/balances/:account_id/:op', async (req, reply) => {
    requireService(req, opts.serviceToken());
    const tenantId = parse(z.uuid(), req.headers[TENANT_HEADER]);
    const { account_id, op } = parse(opParams, req.params);
    parse(idemHeader, req.headers['idempotency-key']);
    const body = parse(opBody, req.body);
    const state = await ops.apply(tenantId, { accountId: account_id, op, appointmentId: body.appointment_id, branchId: body.branch_id, consumerId: body.consumer_id });
    return reply.status(200).send(state);
  });

  const listMine = async (req: FastifyRequest, reply: FastifyReply) => {
    const gw = opts.gatewayToken();
    const actor = trustedActor(req.headers, gw);
    const tenantId = trustedTenant(req.headers, gw);
    if (!actor || !tenantId) throw new AppError('platform.unauthorized', 401);
    if (actor.kind !== 'consumer' && !trustedRoles(req.headers, gw).includes('consumer')) throw new AppError('platform.forbidden', 403);
    const items = await ops.listMine(tenantId, actor.subject_id);
    return reply.status(200).send({ items });
  };
  app.get('/v1/consumer/businesses/:slug/balances', listMine);
  // Obsoleta no contrato (listMyBalancesLegacy); mantida até a remoção com nova versão.
  app.get('/v1/consumer/balances', listMine);

  // Pacotes de um cliente, para a equipe escolher na criação da série (P06; REQ-PAG-062, REQ-SER-004).
  app.get<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/balances', async (req, reply) => {
    const gw = opts.gatewayToken();
    const actor = trustedActor(req.headers, gw);
    const tenantId = trustedTenant(req.headers, gw);
    if (!actor || !tenantId || actor.tenant_id !== tenantId) throw new AppError('platform.unauthorized', 401);
    const roles = trustedRoles(req.headers, gw);
    const inSupportSession = roles.includes('support') && Boolean(actor.support_session_id);
    if (!inSupportSession && !roles.some((r) => STAFF_BALANCE_ROLES.includes(r))) throw new AppError('platform.forbidden', 403);
    const consumerId = parse(z.uuid(), req.params.consumer_id);
    const items = await ops.listMine(tenantId, consumerId);
    // Pacote preso a uma filial só aparece para quem alcança essa filial; sem filial, vale na rede toda.
    const branches = trustedBranchScope(req.headers, gw);
    const visible = branches === null ? items : items.filter((i) => !i.scope_branch_id || branches.includes(i.scope_branch_id));
    return reply.status(200).send({ items: visible });
  });

  app.post('/v1/consumer/packages/:package_id/payments', async (req, reply) => {
    const gw = opts.gatewayToken();
    const actor = trustedActor(req.headers, gw);
    if (!actor) throw new AppError('platform.unauthorized', 401);
    const headerTenantId = trustedTenant(req.headers, gw);
    if (headerTenantId && actor.tenant_id && actor.tenant_id !== headerTenantId) {
      throw new AppError('platform.unauthorized', 401);
    }
    if (actor.kind !== 'consumer' || !trustedRoles(req.headers, gw).includes('consumer')) throw new AppError('platform.forbidden', 403);

    const idemKeyRaw = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemKeyRaw === 'string' ? idemKeyRaw.trim() : '';
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new AppError('platform.validation_failed', 422);
    }

    const paramsParsed = buyPackageParams.safeParse(req.params);
    if (!paramsParsed.success) throw new AppError('platform.validation_failed', 422);
    const bodyParsed = buyPackageBody.safeParse(req.body);
    if (!bodyParsed.success) throw new AppError('platform.validation_failed', 422);

    const tenantId =
      headerTenantId ??
      actor.tenant_id ??
      (opts.resolveTenantByPackageId
        ? await opts.resolveTenantByPackageId(paramsParsed.data.package_id)
        : undefined);
    if (!tenantId) {
      throw new AppError(opts.resolveTenantByPackageId ? 'payments.not_found' : 'platform.unauthorized', opts.resolveTenantByPackageId ? 404 : 401);
    }

    if (opts.isPaymentsEnabled && !opts.isPaymentsEnabled(tenantId)) {
      throw new AppError('payments.disabled', 403);
    }
    if (opts.isCheckoutKillActive && opts.isCheckoutKillActive(tenantId)) {
      throw new AppError('payments.psp_unavailable', 503);
    }

    const body = bodyParsed.data;
    const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
    const correlationId = typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;
    const deviceId = typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'] : undefined;

    const callInput: BuyPackageHttpInput = {
      tenantId,
      consumerId: actor.subject_id,
      packageId: paramsParsed.data.package_id,
      ...(body.branch_id !== undefined ? { branchId: body.branch_id } : {}),
      idempotencyKey,
      method: body.method,
      ...(body.card_token !== undefined ? { cardToken: body.card_token } : {}),
      ...(body.saved_card_id !== undefined ? { savedCardId: body.saved_card_id } : {}),
      ...(body.save_card !== undefined ? { saveCard: body.save_card } : {}),
      ...(body.consent_fee_on_saved_card !== undefined ? { consentFeeOnSavedCard: body.consent_fee_on_saved_card } : {}),
      deviceHash: deviceId ? sha256Hex(deviceId) : null,
      ipHash: req.ip ? sha256Hex(req.ip) : null,
      correlationId,
    };

    try {
      let payment: BuyPackageHttpResponse;
      if (opts.buyPackage) {
        payment = await opts.buyPackage(callInput);
      } else {
        if (!opts.platformDb || !opts.provider || !opts.catalog) {
          throw new AppError('platform.dependency_unavailable', 503);
        }
        const res = await runBuyPackage(
          {
            tenantDb: opts.tenantDb(tenantId),
            platformDb: opts.platformDb,
            provider: opts.provider,
            catalog: opts.catalog,
            ...(opts.tenancy ? { tenancy: opts.tenancy } : {}),
            ...(opts.circuitBreaker ? { circuitBreaker: opts.circuitBreaker } : {}),
            ...(opts.isPaymentsEnabled ? { isPaymentsEnabled: () => opts.isPaymentsEnabled!(tenantId) } : {}),
            ...(opts.isCheckoutKillActive
              ? { isCheckoutKillActive: () => opts.isCheckoutKillActive!(tenantId) }
              : {}),
          },
          callInput,
        );
        payment = {
          payment_id: res.payment_id,
          state: res.state,
          method: res.method,
          amount: res.amount,
          ...(res.pix ? { pix: res.pix } : {}),
          ...(res.credited_account_id !== undefined ? { credited_account_id: res.credited_account_id } : {}),
        };
      }
      checkoutTotal.add(1, { method: body.method, result: payment.state });
      return reply.status(201).send(payment);
    } catch (err) {
      checkoutTotal.add(1, { method: body.method, result: 'error' });
      if (err instanceof PspUnavailableError) {
        throw new AppError('payments.psp_unavailable', 503);
      }
      throw err;
    }
  });
}

/**
 * Consentimento recorrente do cartão salvo, somente leitura, para a 013 (`getRecurringConsent`;
 * REQ-SER-003). Aprovado pelo Roberto em 2026-12-17 como rota interna da 012.
 */
export function registerRecurringConsentRoute(app: FastifyInstance, opts: ConsentRouteOptions): void {
  app.get<{ Params: { consumer_id: string } }>('/v1/internal/payments/consumers/:consumer_id/recurring-consent', async (req, reply) => {
    requireService(req, opts.serviceToken());
    const consumerId = parse(z.uuid(), req.params.consumer_id);
    const consent = await opts.findRecurringConsent(consumerId);
    if (!consent) throw new AppError('payments.recurring_consent_not_found', 404);
    return reply.status(200).send(consent);
  });
}

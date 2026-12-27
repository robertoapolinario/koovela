import { randomUUID } from 'node:crypto';
import type { ServerFlags } from '@koovela/platform-flags';
import { createLogger } from '@koovela/platform-logger';
import { enqueue } from '@koovela/platform-outbox';
import type { PaymentProvider, WebhookEvent } from '@koovela/platform-payments';
import type { DomainModule } from '@koovela/platform-runtime';
import { AppError } from '@koovela/platform-errors';
import { parseSchemaName } from '@koovela/platform-tenancy';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { registerAdminFeeRoutes } from './http/admin-fees.ts';
import { registerBalanceRoutes, registerRecurringConsentRoute } from './http/balances.ts';
import { findRecurringConsent } from './checkout/cards.ts';
import { PspCircuitBreaker } from './checkout/unknown-state.ts';
import { configValue } from './config.ts';
import { balancesDailyJob } from './balances/expiring-soon-job.ts';
import { registerCheckoutRoutes, type CheckoutRouteOptions } from './http/checkout.ts';
import { registerFinanceRoutes } from './http/finance.ts';
import { reconciliationDailyJob } from './reconciliation/job.ts';
import { httpCatalogPackageClient, type CatalogPackagePort } from './clients/catalog.ts';
import { httpSchedulingClient, type SchedulingPort } from './clients/scheduling.ts';
import { httpTenancyVerticalClient, type TenancyVerticalPort } from './clients/tenancy.ts';
import {
  httpWorkforceCommissionClient,
  httpWorkforceSelfClient,
  type WorkforceCommissionPort,
  type WorkforceSelfPort,
} from './clients/workforce.ts';
import { registerIdleFeeRoute } from './http/idle-fee.ts';
import { registerOnSiteRoutes } from './http/on-site.ts';
import { registerPayeeRoutes } from './http/payees.ts';
import { registerRecurringChargeRoute } from './http/recurring-charge.ts';
import { registerRefundRoutes } from './http/refunds.ts';
import { createPaymentWebhookEventHandler, registerWebhookRoutes } from './http/webhooks.ts';
import { resolveHttpProvider } from './provider.ts';
import { closePaymentsFlags, sharedPaymentsFlags } from './release-flag.ts';
import { buildAndPersistSplit } from './split/build.ts';
import { sharedSpaces } from './tenant-db.ts';
import {
  resolveTenantByAppointmentId,
  resolveTenantByPackageId,
  resolveTenantByPaymentRequestId,
} from './tenant-lookup.ts';
import { createKyselyWebhookStore } from './webhooks/kysely-stores.ts';
import type { WebhookEventStore } from './webhooks/receiver.ts';
import {
  appointmentCancelledConsumer,
  fraudActionConsumer,
  paymentsTenantOutboxRelay,
  policyFeeConsumer,
  reconcileUnknownPaymentsJob,
  savedCardsAnonymizeJob,
} from './workers.ts';

const webhookLog = createLogger({ service: 'payments-webhooks', level: 'info' });
const UNRESOLVED_WEBHOOK_CACHE_LIMIT = 10_000;

export interface PaymentsPluginOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly db?: Kysely<any> | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb?: ((tenantId: string) => Kysely<any>) | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly provider?: PaymentProvider | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly flags?: ServerFlags | undefined;
  readonly gatewayToken?: (() => string | undefined) | undefined;
  /** Credencial da API interna `/v1/internal/payments` (saldos de sessões para a 009). */
  readonly serviceToken?: (() => string | undefined) | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
  readonly payAppointment?: CheckoutRouteOptions['payAppointment'] | undefined;
  /** Contexto de pagamento do agendamento na 009 (T028); padrão: cliente HTTP com `SCHEDULING_SERVICE_TOKEN`. */
  readonly scheduling?: SchedulingPort | undefined;
  /** Vertical do negócio na 005 (REQ-PAG-046); padrão: cliente HTTP com `TENANCY_SERVICE_TOKEN`. */
  readonly tenancy?: TenancyVerticalPort | undefined;
  /** Pacotes de sessões no catálogo 006 (T056/T078); padrão: cliente HTTP com `CATALOG_SERVICE_TOKEN`. */
  readonly catalog?: CatalogPackagePort | undefined;
  /** Identidade canônica `professional_id` do colaborador autenticado via 007 (`GET /v1/pro/profile`). */
  readonly workforce?: WorkforceSelfPort | undefined;
  /** Cotação real de comissão via 007 (`POST /v1/internal/workforce/commission/quote`, T023). */
  readonly workforceCommission?: WorkforceCommissionPort | undefined;
  readonly webhookStore?: WebhookEventStore | undefined;
  readonly webhookSecret?: (() => string) | undefined;
  readonly onEvent?: ((event: WebhookEvent) => Promise<void>) | undefined;
}

function readPayloadStr(payload: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const v = payload[key];
    if (typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

async function resolveTenantIdFromSchemas(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schemaLookupDb: Kysely<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenantDbFor: (tenantId: string) => Kysely<any>,
  payload: Record<string, unknown>,
): Promise<string | undefined> {
  const paymentId = readPayloadStr(payload, 'paymentId', 'payment_id');
  const pspPaymentRef = readPayloadStr(payload, 'pspPaymentRef', 'psp_payment_ref');
  const refundId = readPayloadStr(payload, 'refundId', 'refund_id');
  const pspRefundRef = readPayloadStr(payload, 'pspRefundRef', 'psp_refund_ref');
  const pspChargebackRef = readPayloadStr(payload, 'pspChargebackRef', 'psp_chargeback_ref');
  const pspRecipientRef = readPayloadStr(payload, 'pspRecipientRef', 'psp_recipient_ref');

  if (
    !paymentId &&
    !pspPaymentRef &&
    !refundId &&
    !pspRefundRef &&
    !pspChargebackRef &&
    !pspRecipientRef
  ) {
    return undefined;
  }

  let schemaRows: Array<{ schema_name?: unknown; SCHEMA_NAME?: unknown }>;
  try {
    const res = await sql<{ schema_name: string }>`
      SELECT SCHEMA_NAME AS schema_name
      FROM INFORMATION_SCHEMA.SCHEMATA
      WHERE SCHEMA_NAME LIKE 't\\_%'
    `.execute(schemaLookupDb);
    schemaRows = res.rows;
  } catch {
    return undefined;
  }

  for (const row of schemaRows) {
    const rawName = row.schema_name ?? row.SCHEMA_NAME;
    if (typeof rawName !== 'string') continue;
    const tenantId = parseSchemaName(rawName);
    if (!tenantId) continue;

    const db = tenantDbFor(tenantId);
    try {
      if (paymentId) {
        const found = await db
          .selectFrom('payments_payment')
          .select(['id'])
          .where('id', '=', paymentId)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
      if (pspPaymentRef) {
        const found = await db
          .selectFrom('payments_payment')
          .select(['id'])
          .where('psp_payment_ref', '=', pspPaymentRef)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
      if (refundId) {
        const found = await db
          .selectFrom('payments_refund')
          .select(['id'])
          .where('id', '=', refundId)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
      if (pspRefundRef) {
        const found = await db
          .selectFrom('payments_refund')
          .select(['id'])
          .where('psp_refund_ref', '=', pspRefundRef)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
      if (pspChargebackRef) {
        const found = await db
          .selectFrom('payments_chargeback')
          .select(['id'])
          .where('psp_chargeback_ref', '=', pspChargebackRef)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
      if (pspRecipientRef) {
        const found = await db
          .selectFrom('payments_payee')
          .select(['id'])
          .where('psp_recipient_ref', '=', pspRecipientRef)
          .limit(1)
          .executeTakeFirst();
        if (found) return tenantId;
      }
    } catch {
      // Schema may not have payments tables yet; continue scanning remaining schemas.
    }
  }

  return undefined;
}

export const paymentsPlugin = fp(
  async (app: FastifyInstance, opts: PaymentsPluginOptions): Promise<void> => {
    const provider = resolveHttpProvider(opts.provider);
    const gatewayToken = opts.gatewayToken ?? (() => configValue('GATEWAY_SERVICE_TOKEN'));
    const tenantDb = opts.tenantDb ?? (opts.db ? (tenantId: string) => sharedSpaces().tenant(tenantId) : undefined);
    const platformDb = opts.platformDb ?? opts.db;

    registerAdminFeeRoutes(app, { gatewayToken, platformDb });

    // Agenda (009): contexto de pagamento no checkout (T028), atraso no webhook (REQ-PAG-023) e métricas mensais (REQ-PAG-073).
    const scheduling =
      opts.scheduling ??
      httpSchedulingClient({
        baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
        token: () => configValue('SCHEDULING_SERVICE_TOKEN'),
      });

    // Catálogo (006): dados congeláveis de pacotes de sessões no checkout (T056/T078).
    const catalog =
      opts.catalog ??
      httpCatalogPackageClient({
        baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
        token: () => configValue('CATALOG_SERVICE_TOKEN'),
      });

    // Negócio (005): vertical de saúde no split (REQ-PAG-046). Só em `test` sem credencial a consulta fica
    // desligada, para os testes de plugin que não simulam a 005; nos demais ambientes a falta dela recusa a cobrança.
    const tenancy =
      opts.tenancy ??
      (process.env.KOOVELA_ENV === 'test' && !configValue('TENANCY_SERVICE_TOKEN')
        ? undefined
        : httpTenancyVerticalClient({
            baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
            token: () => configValue('TENANCY_SERVICE_TOKEN'),
          }));

    // Workforce (007): resolve `professional_id` canônico do colaborador autenticado nas rotas de recebedor.
    const workforce =
      opts.workforce ??
      httpWorkforceSelfClient({
        baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
      });

    // Workforce (007): cotação real de comissão no checkout (T023 / D17 / D68). Como na vertical acima, só em
    // `test` a falta da credencial desliga a cotação; nos demais ambientes ela recusa a cobrança.
    const workforceCommission =
      opts.workforceCommission ??
      (process.env.KOOVELA_ENV === 'test' && !configValue('WORKFORCE_SERVICE_TOKEN')
        ? undefined
        : httpWorkforceCommissionClient({
            baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
            token: () => {
              const token = configValue('WORKFORCE_SERVICE_TOKEN');
              if (!token) throw new AppError('platform.dependency_unavailable', 503);
              return token;
            },
          }));

    const circuitBreaker = opts.circuitBreaker ?? new PspCircuitBreaker();
    // Em runtime real (`opts.db` vindo de `runtimes/core`), com `opts.flags`, com `REDIS_URL` ou fora
    // de `local`/`test`, avalia as flags reais (`payments.enabled` e `payments.checkout_kill`) em
    // modo fail-closed. Em testes isolados de plugin que omitem `db`/`flags`/`REDIS_URL` (ex.:
    // `pix-split-async.int.test.ts`, `package-purchase*.int.test.ts`), preserva o comportamento
    // anterior sem alterar testes existentes.
    const useSharedFlags =
      opts.flags !== undefined ||
      opts.db !== undefined ||
      Boolean(configValue('REDIS_URL')) ||
      (process.env.KOOVELA_ENV !== undefined &&
        process.env.KOOVELA_ENV !== 'local' &&
        process.env.KOOVELA_ENV !== 'test');
    const flags = useSharedFlags ? (opts.flags ?? sharedPaymentsFlags()) : undefined;
    if (useSharedFlags && !opts.flags) {
      app.addHook('onClose', async () => {
        await closePaymentsFlags();
      });
    }
    const isPaymentsEnabled =
      opts.isPaymentsEnabled ??
      (flags
        ? (tenantId?: string) => flags.isEnabled('payments.enabled', tenantId ? { tenantId } : {})
        : undefined);
    const isCheckoutKillActive =
      opts.isCheckoutKillActive ??
      (flags
        ? (tenantId?: string) => !flags.isEnabled('payments.checkout_kill', tenantId ? { tenantId } : {})
        : undefined);

    const unresolvedWebhooks = new Set<string>();
    const unresolvedWebhookStore: WebhookEventStore = {
      hasProcessed: async (id) => unresolvedWebhooks.has(id),
      markProcessed: async (event: WebhookEvent) => {
        if (unresolvedWebhooks.size >= UNRESOLVED_WEBHOOK_CACHE_LIMIT) {
          const oldest = unresolvedWebhooks.values().next().value;
          if (oldest !== undefined) unresolvedWebhooks.delete(oldest);
        }
        unresolvedWebhooks.add(event.pspEventId);
      },
    };
    const webhookSecret = opts.webhookSecret ?? (() => configValue('PSP_WEBHOOK_SECRET') ?? '');

    const schemaLookupDb = opts.db ?? platformDb;

    const resolveWebhookTenant = async (event: WebhookEvent): Promise<string | undefined> => {
      const rawTenantId = event.payload.tenantId ?? event.payload.tenant_id;
      const explicit =
        typeof rawTenantId === 'string' && rawTenantId.trim().length > 0
          ? rawTenantId.trim()
          : undefined;
      if (explicit) return explicit;
      if (tenantDb && schemaLookupDb) {
        return resolveTenantIdFromSchemas(schemaLookupDb, tenantDb, event.payload);
      }
      return undefined;
    };

    const webhookStore: WebhookEventStore = opts.webhookStore ?? unresolvedWebhookStore;
    const storeForEvent =
      !opts.webhookStore && tenantDb
        ? async (event: WebhookEvent): Promise<WebhookEventStore> => {
            const resolvedTenantId = await resolveWebhookTenant(event);
            if (!resolvedTenantId) {
              webhookLog.warn(
                { psp_event_id: event.pspEventId, event_type: event.type },
                'webhook sem tenant resolvido; deduplicação em memória limitada',
              );
              return unresolvedWebhookStore;
            }
            return createKyselyWebhookStore(tenantDb(resolvedTenantId));
          }
        : undefined;

    const defaultOnEvent = tenantDb
      ? async (event: WebhookEvent): Promise<void> => {
          const resolvedTenantId = await resolveWebhookTenant(event);
          if (!resolvedTenantId) {
            return;
          }

          const resolvedTenant = resolvedTenantId;
          const tdb = tenantDb(resolvedTenant);
          const handler = createPaymentWebhookEventHandler({
            tenantDb: tdb,
            provider,
            resolveTenantId: () => resolvedTenant,
            buildAndPersistSplit,
            isAppointmentExpired: async (appointmentId) => {
              try {
                const ctx = await scheduling.getPaymentContext(resolvedTenant, appointmentId);
                return ctx?.state === 'EXPIRADO';
              } catch {
                return false;
              }
            },
            gatherEvidence: async ({ tenantId, paymentId, appointmentId }) => {
              const payment = await tdb
                .selectFrom('payments_payment')
                .select(['id', 'kind', 'method', 'amount_cents', 'branch_id', 'created_at'])
                .where('id', '=', paymentId)
                .executeTakeFirst();
              let schedulingRef: Record<string, unknown> | null = null;
              try {
                const ctx = await scheduling.getPaymentContext(tenantId, appointmentId);
                if (ctx) {
                  schedulingRef = {
                    appointment_id: ctx.appointment_id,
                    state: ctx.state,
                    branch_id: ctx.branch_id,
                  };
                }
              } catch {
                // Keep evidence gathering non-blocking when scheduling (009/010) is unavailable.
              }
              return {
                payment_id: paymentId,
                appointment_id: appointmentId,
                ...(payment
                  ? {
                      payment_kind: String(payment.kind),
                      payment_method: String(payment.method),
                      amount_cents: Number(payment.amount_cents),
                      branch_id: payment.branch_id ? String(payment.branch_id) : null,
                      payment_created_at: payment.created_at
                        ? new Date(payment.created_at as string | Date).toISOString()
                        : null,
                    }
                  : {}),
                ...(schedulingRef ? { scheduling_context: schedulingRef } : {}),
              };
            },
            onChargebackOpened: async (info) => {
              try {
                await enqueue(tdb as never, 'payments', 'payments.events', {
                  event_id: randomUUID(),
                  event_type: 'payments.chargeback.notify_requested.v1',
                  version: 1,
                  tenant_id: info.tenantId,
                  occurred_at: new Date().toISOString(),
                  actor: { id: 'payments-webhooks', type: 'system' },
                  correlation_id: randomUUID(),
                  data: {
                    chargeback_id: info.chargebackId,
                    payment_id: info.paymentId,
                    appointment_id: info.appointmentId,
                    amount_cents: Number(info.amountCents),
                    due_at: info.dueAt ? info.dueAt.toISOString() : null,
                    reason_code: info.reasonCode,
                  },
                });
              } catch (err) {
                const code = (err as { code?: unknown } | null)?.code;
                if (code !== 'ER_NO_SUCH_TABLE' && code !== 'ER_BAD_DB_ERROR') {
                  webhookLog.warn(
                    {
                      err,
                      tenant_id: info.tenantId,
                      chargeback_id: info.chargebackId,
                      payment_id: info.paymentId,
                    },
                    'falha ao enfileirar aviso de chargeback aberto',
                  );
                }
              }
            },
          });
          await handler(event);
        }
      : undefined;

    const onEvent = opts.onEvent ?? defaultOnEvent;

    registerWebhookRoutes(app, {
      provider,
      store: webhookStore,
      ...(storeForEvent ? { storeForEvent } : {}),
      webhookSecret,
      ...(onEvent ? { onEvent } : {}),
    });

    if (tenantDb) {
      registerPayeeRoutes(app, {
        tenantDb,
        provider,
        gatewayToken,
        workforce,
      });

      const resolvePaymentRequestTenant = schemaLookupDb
        ? (consumerId: string, requestId: string) =>
            resolveTenantByPaymentRequestId(schemaLookupDb, tenantDb, consumerId, requestId)
        : undefined;
      const resolveAppointmentTenant = schemaLookupDb
        ? (consumerId: string, appointmentId: string) =>
            resolveTenantByAppointmentId(schemaLookupDb, scheduling, consumerId, appointmentId)
        : undefined;
      const resolvePackageTenant = schemaLookupDb
        ? (packageId: string) => resolveTenantByPackageId(schemaLookupDb, catalog, packageId)
        : undefined;

      registerOnSiteRoutes(app, {
        tenantDb,
        ...(platformDb ? { platformDb } : {}),
        provider,
        scheduling,
        tenancy,
        workforceCommission,
        circuitBreaker,
        isPaymentsEnabled,
        isCheckoutKillActive,
        gatewayToken,
        ...(resolvePaymentRequestTenant
          ? { resolveTenantByPaymentRequestId: resolvePaymentRequestTenant }
          : {}),
      });

      registerRefundRoutes(app, {
        tenantDb,
        provider,
        gatewayToken,
      });

      registerFinanceRoutes(app, {
        tenantDb,
        gatewayToken,
        serviceToken: opts.serviceToken ?? (() => configValue('PAYMENTS_SERVICE_TOKEN')),
        scheduling,
      });

      registerBalanceRoutes(app, {
        tenantDb,
        ...(platformDb ? { platformDb } : {}),
        provider,
        catalog,
        tenancy,
        circuitBreaker,
        gatewayToken,
        serviceToken: opts.serviceToken ?? (() => configValue('PAYMENTS_SERVICE_TOKEN')),
        isPaymentsEnabled,
        isCheckoutKillActive,
        ...(resolvePackageTenant ? { resolveTenantByPackageId: resolvePackageTenant } : {}),
      });

      if (platformDb) {
        registerRecurringConsentRoute(app, {
          serviceToken: opts.serviceToken ?? (() => configValue('PAYMENTS_SERVICE_TOKEN')),
          findRecurringConsent: (consumerId) => findRecurringConsent(platformDb, consumerId),
        });
        registerIdleFeeRoute(app, { platformDb, tenantDb, serviceToken: opts.serviceToken ?? (() => configValue('PAYMENTS_SERVICE_TOKEN')) });
        registerRecurringChargeRoute(app, {
          tenantDb,
          platformDb,
          provider,
          scheduling,
          tenancy,
          workforceCommission,
          circuitBreaker,
          serviceToken: opts.serviceToken ?? (() => configValue('PAYMENTS_SERVICE_TOKEN')),
          isPaymentsEnabled,
          isCheckoutKillActive,
        });
        registerCheckoutRoutes(app, {
          tenantDb,
          platformDb,
          provider,
          circuitBreaker,
          gatewayToken,
          isPaymentsEnabled,
          isCheckoutKillActive,
          payAppointment: opts.payAppointment,
          scheduling,
          tenancy,
          workforceCommission,
          ...(resolveAppointmentTenant
            ? { resolveTenantByAppointmentId: resolveAppointmentTenant }
            : {}),
        });
      }
    }
  },
  { name: 'payments' },
);

export const domainModule: DomainModule = {
  name: 'payments',
  database: 'koovela_platform',
  plugin: paymentsPlugin,
  hasOutbox: false,
  extraRelay: paymentsTenantOutboxRelay(),
  consumers: [
    policyFeeConsumer(),
    appointmentCancelledConsumer(),
    fraudActionConsumer(),
  ],
  jobs: [
    balancesDailyJob(),
    reconciliationDailyJob(),
    reconcileUnknownPaymentsJob(),
    savedCardsAnonymizeJob(),
  ],
};

export * from './ledger/journal.ts';
export * from './webhooks/receiver.ts';
export * from './fees/config.ts';
export * from './fees/actor-ref.ts';
export * from './fees/repository.ts';
export * from './checkout/split-context.ts';
export * from './events.ts';
export * from './payees/crypto.ts';
export * from './payees/payees.ts';
export * from './release-flag.ts';
export * from './workers.ts';
export * from './http/payees.ts';
export * from './http/admin-fees.ts';
export * from './checkout/cards.ts';
export * from './checkout/attempt-limit.ts';
export * from './http/checkout.ts';
export * from './http/webhooks.ts';
export * from './on-site/on-site.ts';
export * from './checkout/payment-request.ts';
export * from './balances/ledger.ts';
export * from './balances/operations.ts';
export * from './balances/purchase.ts';
export * from './clients/catalog.ts';
export * from './http/balances.ts';
export * from './http/on-site.ts';
export * from './fees/execute.ts';
export * from './refunds/policy-refund.ts';
export * from './refunds/settle.ts';
export * from './refunds/manual.ts';
export * from './chargebacks/chargebacks.ts';
export * from './http/refunds.ts';
export { spacesFrom, sharedSpaces, type PaymentsSpaces } from './tenant-db.ts';

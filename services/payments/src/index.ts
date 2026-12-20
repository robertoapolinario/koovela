import type { DomainModule } from '@koovela/platform-runtime';
import { FakePaymentProvider, type PaymentProvider, type WebhookEvent } from '@koovela/platform-payments';
import { parseSchemaName } from '@koovela/platform-tenancy';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { registerAdminFeeRoutes } from './http/admin-fees.ts';
import { registerBalanceRoutes, registerRecurringConsentRoute } from './http/balances.ts';
import { findRecurringConsent } from './checkout/cards.ts';
import { balancesDailyJob } from './balances/expiring-soon-job.ts';
import { registerCheckoutRoutes, type CheckoutRouteOptions } from './http/checkout.ts';
import { registerFinanceRoutes } from './http/finance.ts';
import { reconciliationDailyJob } from './reconciliation/job.ts';
import { httpCatalogPackageClient, type CatalogPackagePort } from './clients/catalog.ts';
import { httpSchedulingClient, type SchedulingPort } from './clients/scheduling.ts';
import { registerOnSiteRoutes } from './http/on-site.ts';
import { registerPayeeRoutes } from './http/payees.ts';
import { registerRefundRoutes } from './http/refunds.ts';
import { createPaymentWebhookEventHandler, registerWebhookRoutes } from './http/webhooks.ts';
import { buildAndPersistSplit } from './split/build.ts';
import { sharedSpaces } from './tenant-db.ts';
import type { WebhookEventStore } from './webhooks/receiver.ts';

export interface PaymentsPluginOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly db?: Kysely<any> | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb?: ((tenantId: string) => Kysely<any>) | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly provider?: PaymentProvider | undefined;
  readonly gatewayToken?: (() => string | undefined) | undefined;
  /** Credencial da API interna `/v1/internal/payments` (saldos de sessões para a 009). */
  readonly serviceToken?: (() => string | undefined) | undefined;
  readonly isPaymentsEnabled?: (() => boolean) | undefined;
  readonly isCheckoutKillActive?: (() => boolean) | undefined;
  readonly payAppointment?: CheckoutRouteOptions['payAppointment'] | undefined;
  /** Contexto de pagamento do agendamento na 009 (T028); padrão: cliente HTTP com `SCHEDULING_SERVICE_TOKEN`. */
  readonly scheduling?: SchedulingPort | undefined;
  /** Pacotes de sessões no catálogo 006 (T056/T078); padrão: cliente HTTP com `CATALOG_SERVICE_TOKEN`. */
  readonly catalog?: CatalogPackagePort | undefined;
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
    const provider = opts.provider ?? new FakePaymentProvider();
    const gatewayToken = opts.gatewayToken ?? (() => process.env.GATEWAY_SERVICE_TOKEN);
    const tenantDb = opts.tenantDb ?? (opts.db ? (tenantId: string) => sharedSpaces().tenant(tenantId) : undefined);
    const platformDb = opts.platformDb ?? opts.db;

    registerAdminFeeRoutes(app, { gatewayToken, platformDb });

    // Agenda (009): contexto de pagamento no checkout (T028), atraso no webhook (REQ-PAG-023) e métricas mensais (REQ-PAG-073).
    const scheduling =
      opts.scheduling ??
      httpSchedulingClient({
        baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
        token: () => process.env.SCHEDULING_SERVICE_TOKEN,
      });

    // Catálogo (006): dados congeláveis de pacotes de sessões no checkout (T056/T078).
    const catalog =
      opts.catalog ??
      httpCatalogPackageClient({
        baseUrl: process.env.CORE_URL ?? 'http://127.0.0.1:8080',
        token: () => process.env.CATALOG_SERVICE_TOKEN,
      });

    const seenWebhooks = new Set<string>();
    const webhookStore: WebhookEventStore = opts.webhookStore ?? {
      hasProcessed: async (id) => seenWebhooks.has(id),
      markProcessed: async (event: WebhookEvent) => {
        seenWebhooks.add(event.pspEventId);
      },
    };
    const webhookSecret = opts.webhookSecret ?? (() => process.env.PSP_WEBHOOK_SECRET ?? '');

    const schemaLookupDb = opts.db ?? platformDb;
    const defaultOnEvent = tenantDb
      ? async (event: WebhookEvent): Promise<void> => {
          const rawTenantId = event.payload.tenantId ?? event.payload.tenant_id;
          let resolvedTenantId =
            typeof rawTenantId === 'string' && rawTenantId.trim().length > 0
              ? rawTenantId.trim()
              : undefined;

          if (!resolvedTenantId && schemaLookupDb) {
            resolvedTenantId = await resolveTenantIdFromSchemas(
              schemaLookupDb,
              tenantDb,
              event.payload,
            );
          }

          if (!resolvedTenantId) {
            return;
          }

          const resolvedTenant = resolvedTenantId;
          const handler = createPaymentWebhookEventHandler({
            tenantDb: tenantDb(resolvedTenant),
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
          });
          await handler(event);
        }
      : undefined;

    const onEvent = opts.onEvent ?? defaultOnEvent;

    registerWebhookRoutes(app, {
      provider,
      store: webhookStore,
      webhookSecret,
      ...(onEvent ? { onEvent } : {}),
    });

    if (tenantDb) {
      registerPayeeRoutes(app, {
        tenantDb,
        provider,
        gatewayToken,
      });

      registerOnSiteRoutes(app, {
        tenantDb,
        gatewayToken,
      });

      registerRefundRoutes(app, {
        tenantDb,
        provider,
        gatewayToken,
      });

      registerFinanceRoutes(app, {
        tenantDb,
        gatewayToken,
        serviceToken: opts.serviceToken ?? (() => process.env.PAYMENTS_SERVICE_TOKEN),
        scheduling,
      });

      registerBalanceRoutes(app, {
        tenantDb,
        ...(platformDb ? { platformDb } : {}),
        provider,
        catalog,
        gatewayToken,
        serviceToken: opts.serviceToken ?? (() => process.env.PAYMENTS_SERVICE_TOKEN),
        isPaymentsEnabled: opts.isPaymentsEnabled,
        isCheckoutKillActive: opts.isCheckoutKillActive,
      });

      if (platformDb) {
        registerRecurringConsentRoute(app, {
          serviceToken: opts.serviceToken ?? (() => process.env.PAYMENTS_SERVICE_TOKEN),
          findRecurringConsent: (consumerId) => findRecurringConsent(platformDb, consumerId),
        });
        registerCheckoutRoutes(app, {
          tenantDb,
          platformDb,
          provider,
          gatewayToken,
          isPaymentsEnabled: opts.isPaymentsEnabled,
          isCheckoutKillActive: opts.isCheckoutKillActive,
          payAppointment: opts.payAppointment,
          scheduling,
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
  jobs: [balancesDailyJob(), reconciliationDailyJob()],
};

export * from './ledger/journal.js';
export * from './webhooks/receiver.js';
export * from './fees/config.js';
export * from './fees/actor-ref.ts';
export * from './fees/repository.ts';
export * from './checkout/split-context.ts';
export * from './events.js';
export * from './payees/payees.ts';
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

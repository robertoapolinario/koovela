import type { DomainModule } from '@koovela/platform-runtime';
import { FakePaymentProvider, type PaymentProvider, type WebhookEvent } from '@koovela/platform-payments';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { registerAdminFeeRoutes } from './http/admin-fees.ts';
import { registerCheckoutRoutes, type CheckoutRouteOptions } from './http/checkout.ts';
import { registerOnSiteRoutes } from './http/on-site.ts';
import { registerPayeeRoutes } from './http/payees.ts';
import { registerRefundRoutes } from './http/refunds.ts';
import { registerWebhookRoutes } from './http/webhooks.ts';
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
  readonly isPaymentsEnabled?: (() => boolean) | undefined;
  readonly isCheckoutKillActive?: (() => boolean) | undefined;
  readonly payAppointment?: CheckoutRouteOptions['payAppointment'] | undefined;
  readonly webhookStore?: WebhookEventStore | undefined;
  readonly webhookSecret?: (() => string) | undefined;
}

export const paymentsPlugin = fp(
  async (app: FastifyInstance, opts: PaymentsPluginOptions): Promise<void> => {
    const provider = opts.provider ?? new FakePaymentProvider();
    const gatewayToken = opts.gatewayToken ?? (() => process.env.GATEWAY_SERVICE_TOKEN);
    const tenantDb = opts.tenantDb ?? (opts.db ? (tenantId: string) => sharedSpaces().tenant(tenantId) : undefined);
    const platformDb = opts.platformDb ?? opts.db;

    registerAdminFeeRoutes(app, { gatewayToken });

    const seenWebhooks = new Set<string>();
    const webhookStore: WebhookEventStore = opts.webhookStore ?? {
      hasProcessed: async (id) => seenWebhooks.has(id),
      markProcessed: async (event: WebhookEvent) => {
        seenWebhooks.add(event.pspEventId);
      },
    };
    const webhookSecret = opts.webhookSecret ?? (() => process.env.PSP_WEBHOOK_SECRET ?? '');

    registerWebhookRoutes(app, {
      provider,
      store: webhookStore,
      webhookSecret,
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

      if (platformDb) {
        registerCheckoutRoutes(app, {
          tenantDb,
          platformDb,
          provider,
          gatewayToken,
          isPaymentsEnabled: opts.isPaymentsEnabled,
          isCheckoutKillActive: opts.isCheckoutKillActive,
          payAppointment: opts.payAppointment,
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
};

export * from './ledger/journal.js';
export * from './webhooks/receiver.js';
export * from './fees/config.js';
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
export * from './http/on-site.ts';
export * from './fees/execute.ts';
export * from './refunds/policy-refund.ts';
export * from './refunds/manual.ts';
export * from './chargebacks/chargebacks.ts';
export * from './http/refunds.ts';
export { spacesFrom, sharedSpaces, type PaymentsSpaces } from './tenant-db.ts';

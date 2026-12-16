import { FakePaymentProvider, type PaymentProvider } from '@koovela/platform-payments';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { registerCheckoutRoutes, type CheckoutRouteOptions } from './http/checkout.ts';
import { registerPayeeRoutes } from './http/payees.ts';
import { registerWebhookRoutes } from './http/webhooks.ts';
import type { WebhookEventStore } from './webhooks/receiver.ts';

export interface PaymentsPluginOptions {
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

    if (opts.tenantDb) {
      registerPayeeRoutes(app, {
        tenantDb: opts.tenantDb,
        provider,
        gatewayToken,
      });

      if (opts.platformDb) {
        registerCheckoutRoutes(app, {
          tenantDb: opts.tenantDb,
          platformDb: opts.platformDb,
          provider,
          gatewayToken,
          isPaymentsEnabled: opts.isPaymentsEnabled,
          isCheckoutKillActive: opts.isCheckoutKillActive,
          payAppointment: opts.payAppointment,
        });
      }
    }

    if (opts.webhookStore && opts.webhookSecret) {
      registerWebhookRoutes(app, {
        provider,
        store: opts.webhookStore,
        webhookSecret: opts.webhookSecret,
      });
    }
  },
  { name: 'payments' },
);

export * from './ledger/journal.js';
export * from './webhooks/receiver.js';
export * from './fees/config.js';
export * from './events.js';
export * from './payees/payees.ts';
export * from './http/payees.ts';
export * from './checkout/cards.ts';
export * from './checkout/attempt-limit.ts';
export * from './http/checkout.ts';
export * from './http/webhooks.ts';

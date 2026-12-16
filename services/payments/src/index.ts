import { FakePaymentProvider, type PaymentProvider } from '@koovela/platform-payments';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { registerPayeeRoutes } from './http/payees.ts';

export interface PaymentsPluginOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb?: ((tenantId: string) => Kysely<any>) | undefined;
  readonly provider?: PaymentProvider | undefined;
  readonly gatewayToken?: (() => string | undefined) | undefined;
}

export const paymentsPlugin = fp(
  async (app: FastifyInstance, opts: PaymentsPluginOptions): Promise<void> => {
    if (opts.tenantDb) {
      registerPayeeRoutes(app, {
        tenantDb: opts.tenantDb,
        provider: opts.provider ?? new FakePaymentProvider(),
        gatewayToken: opts.gatewayToken ?? (() => process.env.GATEWAY_SERVICE_TOKEN),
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

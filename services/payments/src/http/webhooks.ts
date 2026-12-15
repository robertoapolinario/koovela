import type { PaymentProvider } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { InvalidWebhookSignatureError, receivePspWebhook, type WebhookEventStore } from '../webhooks/receiver.ts';

export function registerWebhookRoutes(
  app: FastifyInstance,
  opts: {
    readonly provider: PaymentProvider;
    readonly store: WebhookEventStore;
    readonly webhookSecret: () => string;
  },
): void {
  app.post('/v1/webhooks/psp/:provider', async (req) => {
    const p = z.object({ provider: z.string().min(1) }).parse(req.params);
    const sig = typeof req.headers['x-psp-signature'] === 'string' ? req.headers['x-psp-signature'] : '';
    const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});

    try {
      const result = await receivePspWebhook({
        provider: opts.provider,
        store: opts.store,
        rawBody,
        signature: sig,
        secret: opts.webhookSecret(),
        onEvent: async () => {},
      });
      return { ok: true, provider: p.provider, ...result };
    } catch (err) {
      if (err instanceof InvalidWebhookSignatureError) {
        throw new AppError('payments.webhook_signature_invalid', 401);
      }
      throw err;
    }
  });
}

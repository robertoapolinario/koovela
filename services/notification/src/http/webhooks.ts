import type { FastifyInstance } from 'fastify';
import { handleProviderWebhook, verifyWebhookSignature, type ProviderWebhookEvent } from '../delivery/webhooks.ts';
import { DeliveryRecorder } from '../delivery/record.ts';

export function registerWebhookRoutes(app: FastifyInstance, recorder: DeliveryRecorder, secret: string): void {
  app.post<{ Params: { provider: ProviderWebhookEvent['provider'] }; Body: Omit<ProviderWebhookEvent, 'provider'> }>(
    '/v1/webhooks/notification/:provider',
    async (request, reply) => {
      const sig = String(request.headers['x-koovela-webhook-secret'] ?? '');
      const raw = JSON.stringify(request.body ?? {});
      if (!verifyWebhookSignature(raw, sig, secret)) {
        return reply.code(401).send({ error: 'invalid_webhook_signature' });
      }
      handleProviderWebhook(recorder, {
        provider: request.params.provider,
        providerRef: request.body.providerRef,
        status: request.body.status,
        ...(request.body.token ? { token: request.body.token } : {}),
        ...(request.body.failureReason ? { failureReason: request.body.failureReason } : {}),
      });
      return reply.code(202).send({ accepted: true });
    },
  );
}

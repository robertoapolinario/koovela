import type { FastifyInstance } from 'fastify';
import { handleProviderWebhook, verifyWebhookSignature, type ProviderWebhookEvent } from '../delivery/webhooks.ts';
import { DeliveryRecorder } from '../delivery/record.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

const SUSPEND_STATUSES = new Set(['bounced', 'dropped', 'unsubscribed', 'invalid_token', 'DeviceNotRegistered']);

export function registerWebhookRoutes(
  app: FastifyInstance,
  recorder: DeliveryRecorder,
  secret: string,
  spaces?: NotificationSpaces,
): void {
  app.post<{
    Params: { provider: ProviderWebhookEvent['provider'] };
    Body: Omit<ProviderWebhookEvent, 'provider'> & { tenant_id?: string };
  }>(
    '/v1/webhooks/notification/:provider',
    async (request, reply) => {
      const sig = String(request.headers['x-koovela-webhook-secret'] ?? '');
      const raw = JSON.stringify(request.body ?? {});
      if (!verifyWebhookSignature(raw, sig, secret)) {
        return reply.code(401).send({ error: 'invalid_webhook_signature' });
      }
      const event: ProviderWebhookEvent = {
        provider: request.params.provider,
        providerRef: request.body.providerRef,
        status: request.body.status,
        ...(request.body.token ? { token: request.body.token } : {}),
        ...(request.body.failureReason ? { failureReason: request.body.failureReason } : {}),
      };
      handleProviderWebhook(recorder, event);

      if (spaces) {
        if (event.token && SUSPEND_STATUSES.has(event.status)) {
          await spaces.global
            .updateTable('notification_destination')
            .set({
              state: 'suspended',
              suspend_reason: event.failureReason ?? event.status,
              updated_at: new Date(),
            })
            .where('token_or_endpoint', '=', event.token)
            .execute();
        }

        const tenantId = request.body.tenant_id;
        if (typeof tenantId === 'string' && /^[0-9a-f-]{36}$/i.test(tenantId) && event.providerRef) {
          await spaces
            .tenant(tenantId)
            .updateTable('notification_delivery')
            .set({
              state: event.status,
              failure_reason: event.failureReason ?? null,
              updated_at: new Date(),
            })
            .where('provider_ref', '=', event.providerRef)
            .execute();
        }
      }

      return reply.code(202).send({ accepted: true });
    },
  );
}

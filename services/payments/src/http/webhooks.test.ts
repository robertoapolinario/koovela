import { createHmac } from 'node:crypto';
import { FakePaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { WebhookEventStore } from '../webhooks/receiver.ts';
import { registerWebhookRoutes } from './webhooks.ts';

describe('POST /v1/webhooks/psp/:provider (T011)', () => {
  it('rejeita assinatura inválida com 401 e deduplica o mesmo psp_event_id', async () => {
    const seen = new Set<string>();
    const store: WebhookEventStore = {
      async hasProcessed(pspEventId: string) {
        return seen.has(pspEventId);
      },
      async markProcessed(ev) {
        seen.add(ev.pspEventId);
      },
    };

    const app = Fastify();
    registerWebhookRoutes(app, {
      provider: new FakePaymentProvider(),
      store,
      webhookSecret: () => 'fake-secret',
    });

    const bad = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': 'wrong' },
      payload: { pspEventId: 'ev-1', pspPaymentRef: 'pay-1', status: 'approved', occurredAt: '2026-12-15T10:01:00Z' },
    });
    expect(bad.statusCode).toBe(401);

    const payload = {
      id: 'ev-1',
      type: 'payment.approved',
      occurredAt: '2026-12-15T10:01:00Z',
      payload: { pspPaymentRef: 'pay-1' },
    };
    const sig = createHmac('sha256', 'fake-secret').update(JSON.stringify(payload)).digest('hex');
    const r1 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().deduplicated).toBe(false);

    const r2 = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json().deduplicated).toBe(true);
  });
});

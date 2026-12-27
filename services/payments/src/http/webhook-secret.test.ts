import { createHmac } from 'node:crypto';
import type { AppError } from '@koovela/platform-errors';
import { FakePaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { registerWebhookRoutes } from './webhooks.ts';

describe('webhook do PSP sem segredo configurado (D63)', () => {
  it('recusa o evento assinado com a chave vazia, sem processar nada', async () => {
    const app = Fastify();
    app.setErrorHandler((err, _req, reply) => {
      const e = err as AppError;
      void reply.status(e.status ?? 500).send({ code: e.code });
    });
    const onEvent = vi.fn(async () => undefined);
    registerWebhookRoutes(app, { provider: new FakePaymentProvider(), store: {} as never, webhookSecret: () => '', onEvent });
    const body = JSON.stringify({ id: 'ev-1', type: 'payment.approved', occurredAt: '2026-12-26T12:00:00.000Z', payload: {} });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'content-type': 'application/json', 'x-psp-signature': createHmac('sha256', '').update(body).digest('hex') },
      payload: body,
    });
    await app.close();
    expect([res.statusCode, res.json()]).toEqual([401, { code: 'payments.webhook_signature_invalid' }]);
    expect(onEvent).not.toHaveBeenCalled();
  });
});

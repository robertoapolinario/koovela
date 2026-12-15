import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FakePaymentProvider, type WebhookEvent } from '@koovela/platform-payments';
import {
  IdempotencyConflictError,
  receivePspWebhook,
  withIdempotency,
  type IdempotencyRecord,
  type IdempotencyStore,
  type WebhookEventStore,
} from './receiver.js';

function makeInMemoryIdempotencyStore(): IdempotencyStore {
  const map = new Map<string, IdempotencyRecord>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async save(record) {
      map.set(record.key, record);
    },
  };
}

function makeInMemoryWebhookStore(): WebhookEventStore {
  const seen = new Set<string>();
  return {
    async hasProcessed(pspEventId) {
      return seen.has(pspEventId);
    },
    async markProcessed(event) {
      seen.add(event.pspEventId);
    },
  };
}

describe('Webhook deduplication & Idempotency-Key (REQ-PAG-004, SC-003)', () => {
  it('processes the same webhook sent 3 times with only 1 effect', async () => {
    const provider = new FakePaymentProvider();
    const store = makeInMemoryWebhookStore();
    const secret = 'test_webhook_secret';
    const rawBody = JSON.stringify({
      id: 'evt_001',
      type: 'payment.approved',
      occurredAt: '2026-12-14T12:00:00Z',
      payload: { paymentId: 'pay_1' },
    });
    const signature = createHmac('sha256', secret).update(rawBody).digest('hex');

    let effects = 0;
    const onEvent = async (_e: WebhookEvent) => {
      effects += 1;
    };

    const r1 = await receivePspWebhook({ provider, rawBody, signature, secret, store, onEvent });
    const r2 = await receivePspWebhook({ provider, rawBody, signature, secret, store, onEvent });
    const r3 = await receivePspWebhook({ provider, rawBody, signature, secret, store, onEvent });

    expect(r1.deduplicated).toBe(false);
    expect(r2.deduplicated).toBe(true);
    expect(r3.deduplicated).toBe(true);
    expect(effects).toBe(1);
  });

  it('returns the same result for the same Idempotency-Key and rejects conflicting payloads', async () => {
    const store = makeInMemoryIdempotencyStore();
    let executions = 0;

    const first = await withIdempotency(store, 'idem_1', { amountCents: 5000 }, async () => {
      executions += 1;
      return { status: 201, body: { paymentId: 'pay_abc' } };
    });

    const second = await withIdempotency(store, 'idem_1', { amountCents: 5000 }, async () => {
      executions += 1;
      return { status: 201, body: { paymentId: 'pay_xyz' } };
    });

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.body).toEqual({ paymentId: 'pay_abc' });
    expect(executions).toBe(1);

    await expect(
      withIdempotency(store, 'idem_1', { amountCents: 9999 }, async () => ({
        status: 201,
        body: {},
      })),
    ).rejects.toThrow(IdempotencyConflictError);
  });
});

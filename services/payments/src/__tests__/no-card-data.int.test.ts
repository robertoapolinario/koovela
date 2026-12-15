import { describe, expect, it } from 'vitest';
import { buildPaymentOutboxEvent, PiiInEventError } from '../events.js';

describe('No card data or PII in payment events (REQ-PAG-003/082, SC-007)', () => {
  it('rejects PAN, CVV, or PII fields in outbox events', () => {
    expect(() =>
      buildPaymentOutboxEvent({
        eventId: 'evt_1',
        eventType: 'payments.payment.approved',
        tenantId: 'ten_1',
        occurredAt: '2026-12-14T12:00:00Z',
        payload: { pan: '4111111111111111' },
      }),
    ).toThrow(PiiInEventError);

    expect(() =>
      buildPaymentOutboxEvent({
        eventId: 'evt_2',
        eventType: 'payments.payment.approved',
        tenantId: 'ten_1',
        occurredAt: '2026-12-14T12:00:00Z',
        payload: { cvv: '123' },
      }),
    ).toThrow(PiiInEventError);
  });

  it('allows non-PII financial references in outbox events', () => {
    const event = buildPaymentOutboxEvent({
      eventId: 'evt_3',
      eventType: 'payments.payment.approved',
      tenantId: 'ten_1',
      occurredAt: '2026-12-14T12:00:00Z',
      payload: { paymentId: 'pay_1', amountCents: 10000 },
    });
    expect(event.payload.paymentId).toBe('pay_1');
  });
});

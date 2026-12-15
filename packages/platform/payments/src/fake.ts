import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  CreatePaymentInput,
  CreatePaymentResult,
  CreateRecipientInput,
  CreateRecipientResult,
  PaymentProvider,
  RefundPaymentInput,
  RefundPaymentResult,
  WebhookEvent,
} from './provider.js';

/**
 * Deterministic fake PaymentProvider for tests and local/dev without a commercial PSP (R2).
 */
export class FakePaymentProvider implements PaymentProvider {
  public readonly name = 'fake';
  private seq = 0;
  private readonly payments = new Map<string, CreatePaymentResult>();
  private readonly refunds = new Map<string, RefundPaymentResult>();

  async createRecipient(input: CreateRecipientInput): Promise<CreateRecipientResult> {
    this.seq += 1;
    return {
      pspRecipientRef: `fake_rcpt_${input.externalRef}_${this.seq}`,
      status: 'active',
    };
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const existing = this.payments.get(input.idempotencyKey);
    if (existing) return existing;

    this.seq += 1;
    const ref = `fake_pay_${this.seq}`;
    const result: CreatePaymentResult =
      input.method === 'pix'
        ? {
            pspPaymentRef: ref,
            status: 'pending',
            pixQrCode: `fake-qr-${ref}`,
            pixCopyPaste: `00020126360014br.gov.bcb.pix0114${ref}`,
            expiresAt: new Date(Date.now() + (input.pixExpiresInSeconds ?? 900) * 1000),
          }
        : {
            pspPaymentRef: ref,
            status: 'approved',
          };

    this.payments.set(input.idempotencyKey, result);
    return result;
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const existing = this.refunds.get(input.idempotencyKey);
    if (existing) return existing;

    this.seq += 1;
    const result: RefundPaymentResult = {
      pspRefundRef: `fake_ref_${this.seq}`,
      status: 'refunded',
    };
    this.refunds.set(input.idempotencyKey, result);
    return result;
  }

  verifyWebhookSignature(rawBody: string | Buffer, signature: string, secret: string): boolean {
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(signature, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  parseWebhookEvent(rawBody: string | Buffer): WebhookEvent {
    const parsed = JSON.parse(typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8')) as {
      id: string;
      type: string;
      occurredAt: string;
      payload?: Record<string, unknown>;
    };
    return {
      pspEventId: parsed.id,
      type: parsed.type,
      occurredAt: new Date(parsed.occurredAt),
      payload: parsed.payload ?? {},
    };
  }
}

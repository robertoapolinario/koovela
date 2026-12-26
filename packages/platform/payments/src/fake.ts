import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Money } from '@koovela/platform-money';
import {
  PspTimeoutError,
  PspUnavailableError,
  type CreatePaymentInput,
  type CreatePaymentResult,
  type CreateRecipientInput,
  type CreateRecipientResult,
  type GetPaymentStatusResult,
  type GetStatementInput,
  type StatementEntry,
  type PaymentProvider,
  type PaymentStatus,
  type RefundPaymentInput,
  type RefundPaymentResult,
  type RefundWebhookEventType,
  type RefundWebhookPayload,
  type WebhookEvent,
} from './provider.ts';

export type FakePaymentBehavior = 'normal' | 'timeout' | 'unavailable' | 'refused';
export type FakeRefundBehavior = 'normal' | 'pending' | 'timeout' | 'unavailable';

export function buildRefundWebhookEvent(params: {
  readonly id?: string;
  readonly type: RefundWebhookEventType;
  readonly occurredAt?: Date;
  readonly payload: RefundWebhookPayload;
}): {
  readonly id: string;
  readonly type: RefundWebhookEventType;
  readonly occurredAt: string;
  readonly payload: RefundWebhookPayload;
} {
  return {
    id: params.id ?? `evt_${randomUUID()}`,
    type: params.type,
    occurredAt: (params.occurredAt ?? new Date()).toISOString(),
    payload: params.payload,
  };
}

/**
 * Deterministic fake PaymentProvider for tests and local/dev without a commercial PSP (R2).
 */
export class FakePaymentProvider implements PaymentProvider {
  public readonly name = 'fake';
  private readonly instanceId = randomUUID().slice(0, 8);
  private seq = 0;
  private nextPaymentBehavior: FakePaymentBehavior = 'normal';
  private nextRefundBehavior: FakeRefundBehavior = 'normal';
  private readonly payments = new Map<string, CreatePaymentResult>();
  private readonly paymentsByRef = new Map<string, GetPaymentStatusResult>();
  private readonly statusByIdempotencyKey = new Map<string, GetPaymentStatusResult>();
  private readonly refunds = new Map<string, RefundPaymentResult>();
  private readonly deletedCardTokens = new Set<string>();
  private readonly amountsByRef = new Map<string, Money>();
  private readonly statement = new Map<string, StatementEntry>();

  setNextPaymentBehavior(behavior: FakePaymentBehavior): void {
    this.nextPaymentBehavior = behavior;
  }

  setNextRefundBehavior(behavior: FakeRefundBehavior): void {
    this.nextRefundBehavior = behavior;
  }

  setPaymentStatus(pspPaymentRef: string, status: PaymentStatus, pspFeeCents?: Money): void {
    const occurredAt = new Date();
    this.paymentsByRef.set(pspPaymentRef, {
      pspPaymentRef,
      status,
      ...(pspFeeCents !== undefined ? { pspFeeCents } : {}),
      occurredAt,
    });
    const amountCents = this.amountsByRef.get(pspPaymentRef);
    if (status === 'approved' && amountCents !== undefined) {
      this.statement.set(pspPaymentRef, {
        kind: 'payment',
        pspRef: pspPaymentRef,
        amountCents,
        ...(pspFeeCents !== undefined ? { feeCents: pspFeeCents } : {}),
        occurredAt,
      });
    }
  }

  /** Simula pagamento criado no PSP após timeout usando a mesma chave de idempotência (T066). */
  setPaymentStatusByIdempotencyKey(
    idempotencyKey: string,
    pspPaymentRef: string,
    status: PaymentStatus,
    pspFeeCents?: Money,
  ): void {
    const entry: GetPaymentStatusResult = {
      pspPaymentRef,
      status,
      ...(pspFeeCents !== undefined ? { pspFeeCents } : {}),
      occurredAt: new Date(),
    };
    this.statusByIdempotencyKey.set(idempotencyKey, entry);
    this.paymentsByRef.set(pspPaymentRef, entry);
  }

  /** Teste da conciliação: troca ou acrescenta uma linha do extrato. */
  putStatementEntry(entry: StatementEntry): void {
    this.statement.set(entry.pspRef, entry);
  }

  /** Teste da conciliação: tira uma linha do extrato. */
  dropStatementEntry(pspRef: string): void {
    this.statement.delete(pspRef);
  }

  async getStatement(input: GetStatementInput): Promise<readonly StatementEntry[]> {
    return [...this.statement.values()].filter(
      (e) => e.occurredAt >= input.from && e.occurredAt < input.to,
    );
  }

  isCardTokenDeleted(pspToken: string): boolean {
    return this.deletedCardTokens.has(pspToken);
  }

  async createRecipient(input: CreateRecipientInput): Promise<CreateRecipientResult> {
    this.seq += 1;
    return {
      pspRecipientRef: `fake_rcpt_${input.externalRef}_${this.instanceId}_${this.seq}`,
      status: 'active',
    };
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const existing = this.payments.get(input.idempotencyKey);
    if (existing) return existing;

    const behavior = this.nextPaymentBehavior;
    this.nextPaymentBehavior = 'normal';

    if (behavior === 'timeout') {
      throw new PspTimeoutError();
    }
    if (behavior === 'unavailable') {
      throw new PspUnavailableError();
    }

    this.seq += 1;
    const ref = `fake_pay_${this.instanceId}_${this.seq}`;

    const result: CreatePaymentResult =
      behavior === 'refused' || input.cardToken === 'tok_refuse'
        ? {
            pspPaymentRef: ref,
            status: 'refused',
            refusalReason: 'insufficient_funds',
          }
        : input.method === 'pix'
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
    this.amountsByRef.set(ref, input.amountCents);
    if (result.status === 'approved') {
      this.statement.set(ref, {
        kind: 'payment',
        pspRef: ref,
        amountCents: input.amountCents,
        occurredAt: new Date(),
      });
    }
    this.paymentsByRef.set(ref, {
      pspPaymentRef: ref,
      status: result.status,
      ...(result.pspFeeCents !== undefined ? { pspFeeCents: result.pspFeeCents } : {}),
      occurredAt: new Date(),
    });
    return result;
  }

  async getPaymentStatus(pspPaymentRef: string): Promise<GetPaymentStatusResult> {
    const found = this.paymentsByRef.get(pspPaymentRef);
    if (!found) {
      throw new Error(`FakePaymentProvider: payment not found (${pspPaymentRef})`);
    }
    return found;
  }

  async getPaymentStatusByIdempotencyKey(idempotencyKey: string): Promise<GetPaymentStatusResult | null> {
    const explicit = this.statusByIdempotencyKey.get(idempotencyKey);
    if (explicit) return explicit;
    const created = this.payments.get(idempotencyKey);
    if (!created) return null;
    return this.paymentsByRef.get(created.pspPaymentRef) ?? null;
  }

  async deleteCardToken(pspToken: string): Promise<void> {
    this.deletedCardTokens.add(pspToken);
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const existing = this.refunds.get(input.idempotencyKey);
    if (existing) return existing;

    const behavior = this.nextRefundBehavior;
    this.nextRefundBehavior = 'normal';

    if (behavior === 'timeout') {
      throw new PspTimeoutError();
    }
    if (behavior === 'unavailable') {
      throw new PspUnavailableError();
    }

    this.seq += 1;
    const result: RefundPaymentResult = {
      pspRefundRef: `fake_ref_${this.instanceId}_${this.seq}`,
      status: behavior === 'pending' ? 'pending' : 'refunded',
    };
    this.refunds.set(input.idempotencyKey, result);
    if (result.status === 'refunded') {
      this.statement.set(result.pspRefundRef, {
        kind: 'refund',
        pspRef: result.pspRefundRef,
        pspPaymentRef: input.pspPaymentRef,
        amountCents: input.amountCents,
        occurredAt: new Date(),
      });
    }
    return result;
  }

  signWebhookPayload(rawBody: string | Buffer, secret: string): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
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

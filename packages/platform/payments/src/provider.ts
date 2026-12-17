import type { Money } from '@koovela/platform-money';

export type PaymentMethod = 'pix' | 'credit_card' | 'debit_card';

export type PaymentStatus = 'pending' | 'unknown' | 'approved' | 'refused' | 'refunded' | 'expired';

export type PayeeStatus = 'under_review' | 'active' | 'rejected' | 'blocked';

export class PspTimeoutError extends Error {
  public readonly code = 'payments.psp_timeout';

  constructor(message = 'PSP request timed out') {
    super(message);
    this.name = 'PspTimeoutError';
  }
}

export class PspUnavailableError extends Error {
  public readonly code = 'payments.psp_unavailable';

  constructor(message = 'PSP is temporarily unavailable') {
    super(message);
    this.name = 'PspUnavailableError';
  }
}

export interface CreateRecipientInput {
  readonly externalRef: string;
  readonly holderType: 'individual' | 'company';
  readonly holderName: string;
  readonly holderDocument: string;
  readonly bankCode: string;
  readonly branchNumber: string;
  readonly accountNumber: string;
  readonly accountDigit: string;
}

export interface CreateRecipientResult {
  readonly pspRecipientRef: string;
  readonly status: PayeeStatus;
}

export interface SplitRule {
  readonly pspRecipientRef: string;
  readonly amountCents: Money;
}

export interface CreatePaymentInput {
  readonly idempotencyKey: string;
  readonly amountCents: Money;
  readonly method: PaymentMethod;
  readonly cardToken?: string;
  readonly pixExpiresInSeconds?: number;
  readonly splits: readonly SplitRule[];
}

export interface CreatePaymentResult {
  readonly pspPaymentRef: string;
  readonly status: PaymentStatus;
  readonly pspFeeCents?: Money;
  readonly refusalReason?: string;
  readonly pixQrCode?: string;
  readonly pixCopyPaste?: string;
  readonly expiresAt?: Date;
}

export interface GetPaymentStatusResult {
  readonly pspPaymentRef: string;
  readonly status: PaymentStatus;
  readonly pspFeeCents?: Money;
  readonly occurredAt: Date;
}

export interface RefundPaymentInput {
  readonly idempotencyKey: string;
  readonly pspPaymentRef: string;
  readonly amountCents: Money;
}

export interface RefundPaymentResult {
  readonly pspRefundRef: string;
  readonly status: 'pending' | 'refunded';
}

export type RefundWebhookEventType = 'refund.settled' | 'refund.failed';

export interface RefundWebhookPayload {
  readonly tenantId?: string;
  readonly tenant_id?: string;
  readonly pspRefundRef?: string;
  readonly psp_refund_ref?: string;
  readonly refundId?: string;
  readonly refund_id?: string;
  readonly reason?: string;
  readonly correlationId?: string;
}

export interface WebhookEvent {
  readonly pspEventId: string;
  readonly type: string;
  readonly occurredAt: Date;
  readonly payload: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: string;
  createRecipient(input: CreateRecipientInput): Promise<CreateRecipientResult>;
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  getPaymentStatus(pspPaymentRef: string): Promise<GetPaymentStatusResult>;
  deleteCardToken(pspToken: string): Promise<void>;
  refundPayment(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  verifyWebhookSignature(rawBody: string | Buffer, signature: string, secret: string): boolean;
  parseWebhookEvent(rawBody: string | Buffer): WebhookEvent;
}

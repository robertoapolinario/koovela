export type PaymentDomainEventType =
  | 'payments.payee.changed'
  | 'payments.payment.approved'
  | 'payments.payment.refused'
  | 'payments.payment.expired'
  | 'payments.refund.settled'
  | 'payments.chargeback.opened'
  | 'payments.reconciliation.diverged';

export interface PaymentOutboxEvent {
  readonly eventId: string;
  readonly eventType: PaymentDomainEventType;
  readonly tenantId: string;
  readonly occurredAt: string;
  readonly payload: Record<string, string | number | boolean | null>;
}

const FORBIDDEN_PII_KEYS = new Set([
  'cpf',
  'cnpj',
  'document',
  'holder_document',
  'holderDocument',
  'pan',
  'cardNumber',
  'card_number',
  'cvv',
  'cvc',
  'email',
  'phone',
  'name',
  'holderName',
  'holder_name',
  'bankAccount',
  'bank_account',
]);

export class PiiInEventError extends Error {
  constructor(key: string) {
    super(`Forbidden PII field "${key}" in payment outbox event`);
    this.name = 'PiiInEventError';
  }
}

export function buildPaymentOutboxEvent(input: PaymentOutboxEvent): PaymentOutboxEvent {
  for (const key of Object.keys(input.payload)) {
    if (FORBIDDEN_PII_KEYS.has(key)) {
      throw new PiiInEventError(key);
    }
  }
  return Object.freeze({
    ...input,
    payload: Object.freeze({ ...input.payload }),
  });
}

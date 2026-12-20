import { createHash } from 'node:crypto';
import type { PaymentProvider, WebhookEvent } from '@koovela/platform-payments';

export interface IdempotencyRecord {
  readonly key: string;
  readonly requestHash: string;
  readonly responseStatus: number;
  readonly responseBody: unknown;
}

export interface IdempotencyStore {
  get(key: string): Promise<IdempotencyRecord | null>;
  save(record: IdempotencyRecord): Promise<void>;
}

export class IdempotencyConflictError extends Error {
  constructor(key: string) {
    super(`Idempotency-Key "${key}" reused with different request payload`);
    this.name = 'IdempotencyConflictError';
  }
}

export function hashRequestPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
}

export async function withIdempotency<T>(
  store: IdempotencyStore,
  key: string,
  payload: unknown,
  execute: () => Promise<{ status: number; body: T }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  const requestHash = hashRequestPayload(payload);
  const existing = await store.get(key);
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new IdempotencyConflictError(key);
    }
    return {
      status: existing.responseStatus,
      body: existing.responseBody as T,
      replayed: true,
    };
  }

  const result = await execute();
  await store.save({
    key,
    requestHash,
    responseStatus: result.status,
    responseBody: result.body,
  });
  return { ...result, replayed: false };
}

export interface WebhookEventStore {
  hasProcessed(pspEventId: string): Promise<boolean>;
  markProcessed(event: WebhookEvent): Promise<void>;
}

export class InvalidWebhookSignatureError extends Error {
  constructor() {
    super('Invalid PSP webhook signature');
    this.name = 'InvalidWebhookSignatureError';
  }
}

export async function receivePspWebhook(params: {
  provider: PaymentProvider;
  rawBody: string | Buffer;
  signature: string;
  secret: string;
  store: WebhookEventStore;
  storeForEvent?: (event: WebhookEvent) => Promise<WebhookEventStore>;
  onEvent: (event: WebhookEvent) => Promise<void>;
}): Promise<{ deduplicated: boolean; event: WebhookEvent }> {
  const valid = params.provider.verifyWebhookSignature(
    params.rawBody,
    params.signature,
    params.secret,
  );
  if (!valid) {
    throw new InvalidWebhookSignatureError();
  }

  const event = params.provider.parseWebhookEvent(params.rawBody);
  const store = params.storeForEvent ? await params.storeForEvent(event) : params.store;
  if (await store.hasProcessed(event.pspEventId)) {
    return { deduplicated: true, event };
  }

  await params.onEvent(event);
  await store.markProcessed(event);
  return { deduplicated: false, event };
}

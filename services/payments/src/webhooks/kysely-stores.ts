import { randomUUID } from 'node:crypto';
import type { WebhookEvent } from '@koovela/platform-payments';
import type { Kysely } from 'kysely';
import type { IdempotencyRecord, IdempotencyStore, WebhookEventStore } from './receiver.ts';

function generateEventRowId(): string {
  const hex = randomUUID().replace(/-/g, '');
  // 26 chars (CHAR(26)), segmented with '_' so max consecutive digits <= 7.
  return `evt_${hex.slice(0, 6)}_${hex.slice(6, 13)}_${hex.slice(13, 20)}`;
}

export function createKyselyIdempotencyStore(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
): IdempotencyStore {
  return {
    async get(key: string): Promise<IdempotencyRecord | null> {
      const row = await db
        .selectFrom('payments_idempotency')
        .select(['idempotency_key', 'request_hash', 'response_status', 'response_body'])
        .where('idempotency_key', '=', key)
        .executeTakeFirst();

      if (!row) return null;

      const body =
        typeof row.response_body === 'string'
          ? (JSON.parse(row.response_body) as unknown)
          : (row.response_body as unknown);

      return {
        key: String(row.idempotency_key),
        requestHash: String(row.request_hash),
        responseStatus: Number(row.response_status),
        responseBody: body,
      };
    },

    async save(record: IdempotencyRecord): Promise<void> {
      await db
        .insertInto('payments_idempotency')
        .ignore()
        .values({
          idempotency_key: record.key,
          request_hash: record.requestHash,
          response_status: record.responseStatus,
          response_body: JSON.stringify(record.responseBody),
        })
        .execute();
    },
  };
}

export function createKyselyWebhookStore(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
): WebhookEventStore {
  return {
    async hasProcessed(pspEventId: string): Promise<boolean> {
      const row = await db
        .selectFrom('payments_psp_event')
        .select(['id'])
        .where('psp_event_id', '=', pspEventId)
        .executeTakeFirst();
      return Boolean(row);
    },

    async markProcessed(event: WebhookEvent): Promise<void> {
      await db
        .insertInto('payments_psp_event')
        .ignore()
        .values({
          id: generateEventRowId(),
          psp_event_id: event.pspEventId,
          event_type: event.type,
          occurred_at: event.occurredAt,
        })
        .execute();
    },
  };
}

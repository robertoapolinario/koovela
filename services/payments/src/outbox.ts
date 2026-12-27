import { createEnvelope, enqueue, newId, type Envelope } from '@koovela/platform-outbox';
import type { Kysely, Transaction } from 'kysely';

const PAYMENTS_EXCHANGE = 'payments.events';

export interface PaymentsEvent {
  readonly eventType: string;
  readonly tenantId: string;
  readonly occurredAt: Date;
  readonly actor: Envelope['actor'];
  /** Sem correlação de origem (ex.: job), nasce uma nova. */
  readonly correlationId?: string | undefined;
  readonly data: Record<string, unknown>;
}

/**
 * Publica pelo outbox um evento do domínio no envelope comum (CONST IX). Os consumidores validam o
 * envelope com esquema estrito e mandam para a DLQ o que não segue o formato.
 */
export async function enqueuePaymentsEvent(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: Transaction<any> | Kysely<any>,
  event: PaymentsEvent,
): Promise<void> {
  await enqueue(
    trx,
    'payments',
    PAYMENTS_EXCHANGE,
    createEnvelope({
      event_type: event.eventType,
      tenant_id: event.tenantId,
      occurred_at: event.occurredAt,
      actor: event.actor,
      correlation_id: event.correlationId ?? newId(),
      data: event.data,
    }),
  );
}

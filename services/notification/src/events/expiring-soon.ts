import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { z } from 'zod';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.payments.expiring_soon';
const PAYMENTS_EXCHANGE = 'payments.events';

/**
 * Topologia do consumidor de sessões de pacote a vencer (spec 011 T064, REQ-CAT-046 da 006).
 * Consome `payments.balance.expiring_soon.v1` no envelope comum (spec 012, PR #224).
 */
export const expiringSoonTopology: Topology = {
  exchange: PAYMENTS_EXCHANGE,
  queue: CONSUMER,
  bindings: ['payments.balance.expiring_soon.v1'],
  dlq: `${CONSUMER}.dlq`,
};

const eventData = z.object({
  account_id: z.uuid(),
  consumer_id: z.uuid(),
  remaining: z.number().int().positive(),
  expires_at: z.string().min(1),
});

/**
 * Enfileira o aviso `package_balance_expiring` uma vez por `event_id` (sem PII no contexto nem em log),
 * preservando sessões restantes e data de vencimento (spec 011 T064).
 * O envio efetivo é feito pelo consumidor ou retomado pela tarefa `dispatch-due`.
 */
export async function applyExpiringSoonEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  if (!env.tenant_id || env.event_type !== 'payments.balance.expiring_soon.v1') return null;
  const e = eventData.parse(env.data);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, (trx) =>
    queueMessage(trx, {
      key: `${env.event_id}:${e.consumer_id}`,
      typeCode: 'package_balance_expiring',
      consumerId: e.consumer_id,
      context: {
        at: e.expires_at,
        remaining: e.remaining,
      },
    }),
  );
}

type Consumer = NonNullable<DomainModule['consumers']>[number];

export function expiringSoonConsumer(spaces: () => NotificationSpaces): Consumer {
  return {
    topology: expiringSoonTopology,
    async handle(_db, env) {
      const id = await applyExpiringSoonEvent(spaces(), env);
      return id ? 'queued' : 'ignored';
    },
  };
}

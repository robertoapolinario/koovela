import type { Envelope, Topology } from '@koovela/platform-outbox';
import { z } from 'zod';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.review_requests';

/** Pedido de avaliação e lembrete (spec 016, REQ-AVA-002). Quando e se pedir é decisão da 016. */
export const reviewRequestsTopology: Topology = {
  exchange: 'engagement.events',
  queue: CONSUMER,
  bindings: ['engagement.review_request.due.v1'],
  dlq: `${CONSUMER}.dlq`,
};

/** Contrato `reviews-events.asyncapi.yaml`. */
const eventData = z.object({ appointment_id: z.uuid(), consumer_id: z.uuid(), reminder: z.boolean() });

export async function applyReviewRequestEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  if (!env.tenant_id) return null;
  const e = eventData.parse(env.data);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, (trx) =>
    queueMessage(trx, {
      key: `${env.event_id}:${e.consumer_id}`,
      typeCode: e.reminder ? 'review_request_reminder' : 'review_request',
      consumerId: e.consumer_id,
      appointmentId: e.appointment_id,
      context: { valid_states: ['CONCLUIDO'] },
    }),
  );
}

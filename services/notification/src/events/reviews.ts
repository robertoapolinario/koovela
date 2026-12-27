import type { Envelope, Topology } from '@koovela/platform-outbox';
import { z } from 'zod';
import type { StaffPort } from '../clients/staff.ts';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const REPLIES = 'notification.review_replies';
const LOW_RATINGS = 'notification.low_ratings';
const exchange = 'engagement.events';

/** Resposta do estabelecimento: avisa o consumidor (spec 016, REQ-AVA-021). */
export const reviewRepliesTopology: Topology = { exchange, queue: REPLIES, bindings: ['engagement.review_reply.posted.v1'], dlq: `${REPLIES}.dlq` };
/** Nota de 1 ou 2 estrelas, no envio ou na edição: avisa a equipe (spec 016, REQ-AVA-021). */
export const lowRatingsTopology: Topology = { exchange, queue: LOW_RATINGS, bindings: ['engagement.review.submitted.v1', 'engagement.review.edited.v1'], dlq: `${LOW_RATINGS}.dlq` };

/** Contrato `reviews-events.asyncapi.yaml`. */
const replyData = z.object({ appointment_id: z.uuid(), consumer_id: z.uuid() });
const reviewData = z.object({ review_id: z.uuid(), branch_id: z.uuid(), professional_id: z.uuid().nullable(), low_rating: z.boolean() });

export async function applyReviewReplyEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  if (!env.tenant_id) return null;
  const e = replyData.parse(env.data);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: REPLIES, eventId: env.event_id }, (trx) =>
    queueMessage(trx, { key: `${env.event_id}:${e.consumer_id}`, typeCode: 'review_reply', consumerId: e.consumer_id, appointmentId: e.appointment_id }),
  );
}

/** Um aviso por pessoa e por avaliação: baixar a nota de novo na edição não repete. Devolve os que entraram na fila. */
export async function applyLowRatingEvent(spaces: NotificationSpaces, staff: StaffPort, env: Envelope): Promise<string[]> {
  if (!env.tenant_id) return [];
  const e = reviewData.parse(env.data);
  if (!e.low_rating) return [];
  const recipients = await staff.recipients({ tenantId: env.tenant_id, branchId: e.branch_id, professionalId: e.professional_id });
  // A chave única da mensagem já impede a repetição, também entre o envio e a edição.
  return spaces.tenant(env.tenant_id).transaction().execute(async (trx) => {
    const queued: string[] = [];
    for (const r of recipients) {
      const id = await queueMessage(trx, {
        key: `low_rating:${e.review_id}:${r.person_id}`,
        typeCode: 'review_low_rating',
        consumerId: r.person_id,
        context: { branch_id: e.branch_id, professional_id: e.professional_id },
      });
      if (id) queued.push(id);
    }
    return queued;
  });
}

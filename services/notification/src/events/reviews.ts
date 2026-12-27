import type { Envelope, Topology } from '@koovela/platform-outbox';
import { z } from 'zod';
import { binToUuid } from '@koovela/platform-tenancy';
import { findAppointmentRef } from '../appointment-view.ts';
import type { StaffPort } from '../clients/staff.ts';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { applyOnce } from './once.ts';

const REPLIES = 'notification.review_replies';
const LOW_RATINGS = 'notification.low_ratings';
const HELD = 'notification.reviews_held';
const DECISIONS = 'notification.review_decisions';
const exchange = 'engagement.events';

/** Resposta do estabelecimento: avisa o consumidor (spec 016, REQ-AVA-021). */
export const reviewRepliesTopology: Topology = { exchange, queue: REPLIES, bindings: ['engagement.review_reply.posted.v1'], dlq: `${REPLIES}.dlq` };
/** Nota de 1 ou 2 estrelas, no envio ou na edição: avisa a equipe (spec 016, REQ-AVA-021). */
export const lowRatingsTopology: Topology = { exchange, queue: LOW_RATINGS, bindings: ['engagement.review.submitted.v1', 'engagement.review.edited.v1'], dlq: `${LOW_RATINGS}.dlq` };
/** Avaliação retida pela triagem: o autor fica sabendo o motivo (spec 016, REQ-AVA-031). */
export const reviewsHeldTopology: Topology = { exchange, queue: HELD, bindings: ['engagement.review.held.v1'], dlq: `${HELD}.dlq` };
/** Decisão da moderação: avisa o autor e o estabelecimento (spec 016, REQ-AVA-033). */
export const reviewDecisionsTopology: Topology = { exchange, queue: DECISIONS, bindings: ['engagement.review_report.decided.v1'], dlq: `${DECISIONS}.dlq` };

/** Contrato `reviews-events.asyncapi.yaml`. */
const replyData = z.object({ appointment_id: z.uuid(), consumer_id: z.uuid() });
const reviewData = z.object({ review_id: z.uuid(), branch_id: z.uuid(), professional_id: z.uuid().nullable(), low_rating: z.boolean() });
const heldData = z.object({ appointment_id: z.uuid(), hold_reason: z.string() });
const decisionData = z.object({ review_id: z.uuid(), appointment_id: z.uuid(), branch_id: z.uuid(), decision: z.enum(['publish', 'keep', 'remove']), reason: z.string() });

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

/** O evento não traz o autor: ele vem do agendamento que este domínio já guarda. */
async function authorOf(spaces: NotificationSpaces, tenantId: string, appointmentId: string): Promise<string> {
  const ref = await findAppointmentRef(spaces.tenant(tenantId), appointmentId);
  if (!ref) throw new Error('aviso de moderação sem o agendamento');
  return binToUuid(ref.consumer_id);
}

export async function applyReviewHeldEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  if (!env.tenant_id) return null;
  const e = heldData.parse(env.data);
  const consumerId = await authorOf(spaces, env.tenant_id, e.appointment_id);
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: HELD, eventId: env.event_id }, (trx) =>
    queueMessage(trx, { key: `${env.event_id}:${consumerId}`, typeCode: 'review_held', consumerId, appointmentId: e.appointment_id, context: { moderation: { hold_reason: e.hold_reason } } }),
  );
}

/** Os dois lados recebem a decisão com o motivo. A chave por evento e pessoa impede a repetição. */
export async function applyReviewDecisionEvent(spaces: NotificationSpaces, staff: StaffPort, env: Envelope): Promise<string[]> {
  if (!env.tenant_id) return [];
  const e = decisionData.parse(env.data);
  const consumerId = await authorOf(spaces, env.tenant_id, e.appointment_id);
  const recipients = await staff.recipients({ tenantId: env.tenant_id, branchId: e.branch_id, professionalId: null });
  const moderation = { decision: e.decision, reason: e.reason };
  return spaces.tenant(env.tenant_id).transaction().execute(async (trx) => {
    const queued = [await queueMessage(trx, { key: `${env.event_id}:${consumerId}`, typeCode: 'review_decision', consumerId, appointmentId: e.appointment_id, context: { moderation } })];
    for (const r of recipients) {
      queued.push(await queueMessage(trx, { key: `${env.event_id}:${r.person_id}`, typeCode: 'review_decision_staff', consumerId: r.person_id, context: { branch_id: e.branch_id, professional_id: null, moderation } }));
    }
    return queued.filter((id) => id !== null);
  });
}

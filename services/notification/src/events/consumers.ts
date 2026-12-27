import { createLogger } from '@koovela/platform-logger';
import type { Envelope } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { deliverMessage, type DeliverDeps } from '../dispatch/deliver.ts';
import { appointmentsTopology, applyAppointmentEvent } from './appointments.ts';
import { applyCareConsentEvent, careConsentsTopology } from './care-consents.ts';
import { applyReviewRequestEvent, reviewRequestsTopology } from './review-requests.ts';
import { applyLowRatingEvent, applyReviewDecisionEvent, applyReviewHeldEvent, applyReviewReplyEvent, lowRatingsTopology, reviewDecisionsTopology, reviewRepliesTopology, reviewsHeldTopology } from './reviews.ts';
import { applySlotOfferEvent, slotOffersTopology } from './slot-offers.ts';
import { applySeriesEvent, seriesTopology } from './series.ts';

const log = createLogger({ service: 'notification', level: 'info' });

type Consumer = NonNullable<DomainModule['consumers']>[number];

/**
 * Consumidores de `scheduling.events` e `engagement.events` (REQ-NOT-031). O aviso é gravado na transação do evento e enviado logo
 * depois; se o envio não terminar, a tarefa `dispatch-due` continua dali, e o evento não volta para a fila.
 */
export function schedulingConsumers(deps: () => DeliverDeps): Consumer[] {
  const handle =
    (apply: (d: DeliverDeps, env: Envelope) => Promise<string | readonly string[] | null>): Consumer['handle'] =>
    async (_db, env) => {
      const d = deps();
      const queued = await apply(d, env);
      let outcome = 'applied';
      if (!env.tenant_id) return outcome;
      for (const messageId of typeof queued === 'string' ? [queued] : (queued ?? [])) {
        try {
          outcome = await deliverMessage(d, env.tenant_id, messageId);
        } catch (err) {
          log.warn({ err, tenant_id: env.tenant_id, message_id: messageId }, 'envio interrompido; a tarefa periódica continua');
          outcome = 'queued';
        }
      }
      return outcome;
    };
  return [
    { topology: appointmentsTopology, handle: handle((d, env) => applyAppointmentEvent(d.spaces, env, d.now?.())) },
    { topology: seriesTopology, handle: handle((d, env) => applySeriesEvent(d.spaces, env)) },
    { topology: slotOffersTopology, handle: handle((d, env) => applySlotOfferEvent(d.spaces, env)) },
    { topology: reviewRequestsTopology, handle: handle((d, env) => applyReviewRequestEvent(d.spaces, env)) },
    { topology: reviewRepliesTopology, handle: handle((d, env) => applyReviewReplyEvent(d.spaces, env)) },
    { topology: reviewsHeldTopology, handle: handle((d, env) => applyReviewHeldEvent(d.spaces, env)) },
    {
      topology: reviewDecisionsTopology,
      handle: handle((d, env) => {
        if (!d.staff) throw new Error('contatos da equipe não configurados');
        return applyReviewDecisionEvent(d.spaces, d.staff, env);
      }),
    },
    {
      topology: lowRatingsTopology,
      handle: handle((d, env) => {
        if (!d.staff) throw new Error('contatos da equipe não configurados');
        return applyLowRatingEvent(d.spaces, d.staff, env);
      }),
    },
    {
      topology: careConsentsTopology,
      handle: handle((d, env) => applyCareConsentEvent(d.spaces, d.ports, d.staff, env)),
    },
  ];
}

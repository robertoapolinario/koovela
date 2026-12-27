import { OFFER_CHANNELS } from '@koovela/platform-crypto';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { z } from 'zod';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { SCHEDULING_EXCHANGE } from './appointments.ts';
import { applyOnce } from './once.ts';

const CONSUMER = 'notification.slot_offers';

/** Vaga da fila ou horário ocioso com desconto (spec 014, D60). Para quem, quando e por quanto tempo é decisão da 014. */
export const slotOffersTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: CONSUMER,
  bindings: ['scheduling.slot_offer.sent.v1'],
  dlq: `${CONSUMER}.dlq`,
};

/** Só os campos usados aqui (contrato `waitlist-idle-events.asyncapi.yaml`). */
const eventData = z.object({
  offer_id: z.uuid(),
  offer_group_id: z.uuid(),
  kind: z.string(),
  professional_id: z.uuid(),
  consumer_id: z.uuid(),
  business_id: z.uuid(),
  branch_id: z.uuid(),
  item_kind: z.string().min(1),
  item_id: z.uuid(),
  start_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  group_starts: z.array(z.iso.datetime()).min(1).max(3).optional(),
  discount_bps: z.number().int().min(0).max(10_000).nullable().optional(),
  price_cents: z.number().int().min(0).nullable().optional(),
  channels: z.array(z.enum(OFFER_CHANNELS)).optional(),
});

/** Cada horário tem o seu evento, mas a pessoa recebe um aviso só: a chave é o grupo de horários. */
export async function applySlotOfferEvent(spaces: NotificationSpaces, env: Envelope): Promise<string | null> {
  if (!env.tenant_id) return null;
  const e = eventData.parse(env.data);
  if (e.kind !== 'waitlist' && e.kind !== 'idle') return null;
  // Sem canal aceito não há oferta com desconto (REQ-FIL-040).
  const idle = e.kind === 'idle' ? { professional_id: e.professional_id, discount_bps: e.discount_bps ?? 0, price_cents: e.price_cents?.toString() ?? null, channels: e.channels ?? [] } : undefined;
  if (idle && idle.channels.length === 0) return null;
  return applyOnce(spaces, { tenantId: env.tenant_id, consumer: CONSUMER, eventId: env.event_id }, (trx) =>
    queueMessage(trx, {
      key: `offer:${e.offer_group_id}:${e.consumer_id}`,
      typeCode: idle ? 'idle_slot_offer' : 'waitlist_slot_available',
      consumerId: e.consumer_id,
      context: {
        offer: { offer_id: e.offer_id, business_id: e.business_id, branch_id: e.branch_id, item_kind: e.item_kind, item_id: e.item_id, starts: e.group_starts ?? [e.start_at], expires_at: e.expires_at, ...(idle ? { idle } : {}) },
      },
    }),
  );
}

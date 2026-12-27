import { binToUuid } from '@koovela/platform-tenancy';
import type { Selectable, Transaction } from 'kysely';
import type { SchedulingTenantDb, SlotOfferState } from '../db.ts';
import { enqueueSchedulingEvent, type SchedulingEventContext } from '../events.ts';
import { recordSlotOffer } from '../metrics.ts';

export type OfferRow = Selectable<SchedulingTenantDb['scheduling_slot_offer']>;
type Trx = Transaction<SchedulingTenantDb>;

/** `data` dos eventos `scheduling.slot_offer.*` (contrato waitlist-idle-events.asyncapi.yaml). */
export function offerEventData(o: OfferRow, options?: readonly OfferRow[]): Record<string, unknown> {
  return {
    offer_id: binToUuid(o.offer_id),
    offer_group_id: binToUuid(o.offer_group_id),
    kind: o.kind,
    consumer_id: binToUuid(o.consumer_id),
    business_id: binToUuid(o.business_id),
    branch_id: binToUuid(o.branch_id),
    professional_id: binToUuid(o.professional_id),
    item_kind: o.item_kind,
    item_id: binToUuid(o.item_id),
    start_at: new Date(o.start_at).toISOString(),
    end_at: new Date(o.end_at).toISOString(),
    expires_at: new Date(o.expires_at).toISOString(),
    discount_bps: o.discount_bps,
    round: o.round,
    ...(options ? { group_starts: options.map((x) => new Date(x.start_at).toISOString()) } : {}),
  };
}

/** Encerra ofertas ainda abertas e publica o evento de cada uma. Só conta as que esta transação encerrou. */
export async function settleOffers(trx: Trx, offers: readonly OfferRow[], state: Exclude<SlotOfferState, 'sent'>, now: Date, ctx: SchedulingEventContext): Promise<number> {
  let settled = 0;
  for (const o of offers) {
    const r = await trx.updateTable('scheduling_slot_offer').set({ state, updated_at: now }).where('offer_id', '=', o.offer_id).where('state', '=', 'sent').executeTakeFirst();
    if (r.numUpdatedRows === 0n) continue;
    settled += 1;
    recordSlotOffer(o.kind, o.round, state);
    await enqueueSchedulingEvent(trx, `scheduling.slot_offer.${state}.v1`, offerEventData(o), ctx);
  }
  return settled;
}

/** A entrada fica `offered` enquanto tiver oferta no prazo; sem nenhuma, volta a `active`. */
export async function refreshEntries(trx: Trx, entryIds: readonly (Buffer | null)[], now: Date): Promise<void> {
  for (const id of new Map(entryIds.filter((e): e is Buffer => e !== null).map((e) => [e.toString('hex'), e])).values()) {
    const live = await trx.selectFrom('scheduling_slot_offer').select('offer_id').where('entry_id', '=', id).where('state', '=', 'sent').where('expires_at', '>', now).executeTakeFirst();
    await trx
      .updateTable('scheduling_waitlist_entry')
      .set({ state: live ? 'offered' : 'active', updated_at: now })
      .where('entry_id', '=', id)
      .where('state', '=', live ? 'active' : 'offered')
      .execute();
  }
}

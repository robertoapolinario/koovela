import { OFFER_CHANNELS, type OfferChannel } from '@koovela/platform-crypto';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

/**
 * Quem aceitou receber ofertas de um negócio, e por onde (REQ-FIL-040). É a única leitura do consentimento fora do
 * cadastro: a spec 028 troca a tabela por `engagement_marketing_consent` sem mexer no varredor.
 */
export interface OfferConsent {
  /** Consumidor → canais ligados agora. Quem não está no mapa não recebe. */
  channelsByConsumer(tenant: Kysely<SchedulingTenantDb>, businessId: string): Promise<ReadonlyMap<string, readonly OfferChannel[]>>;
}

export const optinConsent: OfferConsent = {
  async channelsByConsumer(tenant, businessId) {
    const rows = await tenant.selectFrom('scheduling_offer_optin').select(['consumer_id', 'channel']).where('business_id', '=', uuidToBin(businessId)).where('opted_out_at', 'is', null).execute();
    const out = new Map<string, OfferChannel[]>();
    for (const r of rows) {
      const id = binToUuid(r.consumer_id);
      out.set(id, OFFER_CHANNELS.filter((c) => c === r.channel || out.get(id)?.includes(c)));
    }
    return out;
  },
};

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { seedOffers, type OfferSeed } from '../__tests__/offers-seed.ts';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { FREE_STARTS, startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { listTenantWaitlist } from '../waitlist/entry.ts';
import { acceptOffer } from './accept.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv({ withRedis: true });
}, 180_000);
afterAll(async () => env?.stop());

const accept = (s: OfferSeed, o: { readonly consumerId: string; readonly offerId: string }) =>
  acceptOffer(s.offerDeps, { tenantId: s.tenantId, consumerId: o.consumerId, offerId: o.offerId, channel: 'consumer_app', correlationId: newId() });

/** Portão de merge (T004; REQ-FIL-013, SC-002): zero reserva dupla no aceite. */
describe('aceites simultâneos da mesma vaga', () => {
  it('um vence; os outros veem que a vaga já foi preenchida e continuam na fila', async () => {
    for (let round = 0; round < 8; round += 1) {
      const s = await seedOffers(env, 3);
      await s.freed();
      const offers = await s.offers();
      expect(offers).toHaveLength(3);
      const results = await Promise.allSettled(offers.map((o) => accept(s, o)));

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map((r) => (r.reason as { code?: string }).code)).toEqual(['offer.slot_already_filled', 'offer.slot_already_filled']);
      expect((await s.offers()).map((o) => o.state).sort()).toEqual(['accepted', 'lost', 'lost']);
      const held = await s.deps.tenant.selectFrom('scheduling_occupancy').select('occupancy_id').where('professional_id', '=', uuidToBin(s.proId)).where('released_at', 'is', null).execute();
      expect(held).toHaveLength(1);
      const loser = offers[results.findIndex((r) => r.status === 'rejected')]!;
      expect(await listTenantWaitlist({ ...s.deps, now: () => s.clock.now }, s.tenantId, loser.consumerId)).toHaveLength(1);
    }
  });

  it('toque duplo da mesma pessoa abre uma reserva só', async () => {
    const s = await seedOffers(env, 1);
    await s.freed();
    const [offer] = await s.offers();
    const results = await Promise.allSettled([accept(s, offer!), accept(s, offer!)]);
    const drafts = await s.deps.tenant.selectFrom('scheduling_appointment').select('appointment_id').where('state', '=', 'RASCUNHO').execute();
    expect(drafts).toHaveLength(1);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    // Repetir depois devolve a mesma reserva.
    expect((await accept(s, offer!)).start_at).toBe(FREE_STARTS[0]);
    expect((await s.offers())[0]?.state).toBe('accepted');
  });

  it('no limite de 5 futuros, recusa antes de segurar o horário', async () => {
    const s = await seedOffers(env, 1);
    await s.freed();
    const [offer] = await s.offers();
    const key = { business_id: uuidToBin(s.businessId), consumer_id: uuidToBin(offer!.consumerId) };
    await s.deps.tenant.insertInto('scheduling_consumer_future_counter').values({ ...key, future_count: 5 }).onDuplicateKeyUpdate({ future_count: 5 }).execute();
    await expect(accept(s, offer!)).rejects.toMatchObject({ code: 'scheduling.future_limit_reached' });
    expect(await s.deps.tenant.selectFrom('scheduling_occupancy').select('occupancy_id').execute()).toHaveLength(0);
    expect((await s.offers())[0]?.state).toBe('sent');
  });
});

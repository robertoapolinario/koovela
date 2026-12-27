import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOffers } from '../__tests__/offers-seed.ts';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { acceptOffer, dismissOffer, getOffer } from './accept.ts';
import { newId } from '@koovela/platform-outbox';
import { runDueRounds } from './rounds.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('nunca duas ofertas do mesmo horário para a mesma pessoa (T005; REQ-FIL-061)', () => {
  it('com vários `workers` e o horário liberado de novo', async () => {
    const s = await seedOffers(env, 2);
    await Promise.all([s.freed(), s.freed({ type: 'scheduling.policy.slot_freed_late.v1' }), runDueRounds(s.rounds, s.tenantId), runDueRounds(s.rounds, s.tenantId)]);
    expect((await s.offers()).map((o) => o.consumerId)).toEqual(s.queue.map((q) => q.consumerId));

    s.clock.now = new Date(s.clock.now.getTime() + 20 * 60_000);
    await s.freed();
    expect(await s.offers()).toHaveLength(2);
  });

  it('oferta vencida não aceita nem dispensa; a de outra pessoa não existe', async () => {
    const s = await seedOffers(env, 2);
    await s.freed();
    const [mine, theirs] = await s.offers();
    const who = { tenantId: s.tenantId, consumerId: mine!.consumerId, offerId: mine!.offerId, correlationId: newId() };
    await expect(getOffer(s.offerDeps, { ...who, offerId: theirs!.offerId })).rejects.toMatchObject({ code: 'offer.not_found' });
    s.clock.now = new Date(s.clock.now.getTime() + 15 * 60_000);
    // A tarefa periódica ainda não passou: o prazo vale mesmo assim.
    await expect(acceptOffer(s.offerDeps, { ...who, channel: 'consumer_web' })).rejects.toMatchObject({ code: 'offer.expired' });
    await expect(dismissOffer(s.offerDeps, who)).rejects.toMatchObject({ code: 'offer.expired' });
  });
});

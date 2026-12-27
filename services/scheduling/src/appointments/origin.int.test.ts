import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { seedIdle } from '../__tests__/idle-seed.ts';
import { seedOffers, type OfferSeed } from '../__tests__/offers-seed.ts';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { acceptOffer } from '../offers/accept.ts';
import { commissionInputFor } from './commission-items.ts';
import { rescheduleAppointment } from './reschedule.ts';

/** T047 (spec 014; REQ-FIL-033 e 051, D17): origem, preço líquido e desconto congelados no agendamento da oferta. */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv({ withRedis: true });
}, 180_000);
afterAll(() => env?.stop());

const rowOf = (s: OfferSeed, id: string) => s.deps.tenant.selectFrom('scheduling_appointment').selectAll().where('appointment_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
const frozenOf = async (s: OfferSeed, id: string) => {
  const r = await rowOf(s, id);
  return { origin: r.origin, ref: r.origin_ref, price: Number(r.price_snapshot_cents), discount: Number(r.idle_discount_cents) };
};
const accept = (s: OfferSeed, consumerId: string, offerId: string) => acceptOffer(s.offerDeps, { tenantId: s.tenantId, consumerId, offerId, channel: 'consumer_web', correlationId: newId() });
const setPrice = (s: OfferSeed, cents: bigint) => env.state.services.set(s.itemId, { ...env.state.services.get(s.itemId)!, price: { amount_cents: cents, currency: 'BRL' } });

it('horário ocioso: preço e desconto da oferta continuam na remarcação, e a comissão recebe o cheio e o desconto', async () => {
  const s = await seedIdle(env, 1, { until: '2026-08-03T18:00:00.000Z' });
  await s.scan();
  const [offer] = await s.idleOffers();
  // O preço subiu depois do aviso: vale o que a oferta prometeu.
  setPrice(s, 9000n);
  const draft = await accept(s, offer!.consumerId, offer!.offerId);
  const expected = { origin: 'idle_offer', ref: offer!.offerId, price: 6400, discount: 2600 };
  expect(await frozenOf(s, draft.appointment_id)).toEqual(expected);

  const commission = await commissionInputFor({ tenant: s.deps.tenant, ports: env.ports, tenantId: s.tenantId }, await rowOf(s, draft.appointment_id));
  expect(commission?.items).toMatchObject([{ service_id: s.itemId, full_price_cents: 9000n, discount_cents: 2600n }]);

  await s.deps.tenant.updateTable('scheduling_appointment').set({ state: 'CONFIRMADO' }).where('appointment_id', '=', uuidToBin(draft.appointment_id)).execute();
  setPrice(s, 10_000n);
  const moved = await rescheduleAppointment(
    { tenantFor: () => s.deps.tenant, projections: env.spaces.projections, ports: env.ports, getRedis: async () => env.redis, now: () => s.clock.now } as never,
    { appointmentId: draft.appointment_id, actorType: 'consumer', actorId: offer!.consumerId, tenantId: s.tenantId, startIso: '2026-08-03T17:30:00.000Z', correlationId: newId() },
  );
  expect(moved.appointment_id).not.toBe(draft.appointment_id);
  expect(await frozenOf(s, moved.appointment_id)).toEqual(expected);
});

it('se o preço cheio caiu abaixo do prometido, vale o menor, sem desconto negativo', async () => {
  const s = await seedIdle(env, 1);
  await s.scan();
  const [offer] = await s.idleOffers();
  setPrice(s, 5000n);
  const draft = await accept(s, offer!.consumerId, offer!.offerId);
  expect(await frozenOf(s, draft.appointment_id)).toMatchObject({ price: 5000, discount: 0 });
});

it('vaga da fila: preço cheio e sem desconto', async () => {
  const s = await seedOffers(env, 1);
  await s.freed();
  const [offer] = await s.offers();
  const draft = await accept(s, offer!.consumerId, offer!.offerId);
  expect(await frozenOf(s, draft.appointment_id)).toEqual({ origin: 'waitlist', ref: offer!.offerId, price: 8000, discount: 0 });
});

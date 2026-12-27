import { afterAll, beforeAll, expect, it } from 'vitest';
import Fastify from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { addAppointment, seedIdle } from '../__tests__/idle-seed.ts';
import { seedOffers, type OfferSeed } from '../__tests__/offers-seed.ts';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { problemHandler } from '../http/problem.ts';
import { registerInternalRoutes } from '../http/internal.ts';
import { acceptOffer } from '../offers/accept.ts';
import { idleResults } from './results.ts';
import type { IdleRuleDeps } from './rule.ts';

/**
 * T038 (spec 014, US6; REQ-FIL-050 a 052, SC-006): a origem e a vertical chegam à 012, que cobra a taxa, e o resultado
 * do período soma o que as ofertas renderam.
 */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv({ withRedis: true });
}, 180_000);
afterAll(() => env?.stop());

const accept = (s: OfferSeed, o: { consumerId: string; offerId: string }) => acceptOffer(s.offerDeps, { tenantId: s.tenantId, consumerId: o.consumerId, offerId: o.offerId, channel: 'consumer_web', correlationId: newId() });

async function paymentContext(s: OfferSeed, appointmentId: string, ports = env.ports) {
  const app = Fastify();
  problemHandler(app);
  registerInternalRoutes(app, { spaces: env.spaces, ports, serviceToken: () => 'svc' } as never);
  const r = await app.inject({ url: `/v1/internal/scheduling/appointments/${appointmentId}/payment-context`, headers: { authorization: 'Bearer svc', [TENANT_HEADER]: s.tenantId } });
  await app.close();
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as Record<string, unknown>;
}

it('o contexto de pagamento leva a origem, o preço com desconto e a vertical', async () => {
  const s = await seedIdle(env, 1);
  await s.scan();
  const { appointment_id: id } = await accept(s, (await s.idleOffers())[0]!);
  expect(await paymentContext(s, id)).toMatchObject({ origin: 'idle_offer', is_health_vertical: false, amount_cents: 6400 });

  env.state.businessesByTenant.set(s.tenantId, env.state.businessesByTenant.get(s.tenantId)!.map((b) => ({ ...b, health_restrictions: true })));
  expect(await paymentContext(s, id)).toMatchObject({ is_health_vertical: true });
  // A 005 fora do ar não derruba o contexto: o checkout confere a vertical por conta própria.
  const down = { ...env.ports, tenancy: { ...env.ports.tenancy, getBusinessesSummary: () => Promise.reject(new Error('fora do ar')) } };
  expect(await paymentContext(s, id, down)).toMatchObject({ origin: 'idle_offer', is_health_vertical: null });
});

it('a vaga que veio só da fila não tem desconto nem a origem que paga a taxa', async () => {
  const s = await seedOffers(env, 1);
  await s.freed();
  const { appointment_id: id } = await accept(s, (await s.offers())[0]!);
  expect(await paymentContext(s, id)).toMatchObject({ origin: 'waitlist', amount_cents: 8000, full_price_cents: 8000 });
});

it('soma no período, pelo dia da filial, só o que veio das ofertas da regra', async () => {
  const s = await seedIdle(env, 2);
  await s.scan();
  const offers = await s.idleOffers();
  await accept(s, offers[0]!);

  const day = (iso: string) => new Date(iso);
  const done = async (start: string, over: { price?: bigint; discount?: bigint; final?: bigint; origin?: 'idle_offer' | 'waitlist'; state?: 'CONCLUIDO' | 'CONFIRMADO' } = {}) => {
    const id = await addAppointment(s, newId(), { start: day(start), state: over.state ?? 'CONCLUIDO', origin: over.origin ?? 'idle_offer' });
    await s.deps.tenant
      .updateTable('scheduling_appointment')
      .set({ price_snapshot_cents: over.price ?? 6400n, idle_discount_cents: over.discount ?? 1600n, final_amount_cents: over.final ?? null })
      .where('appointment_id', '=', uuidToBin(id))
      .execute();
    return id;
  };
  // 23:30 do dia 3 em São Paulo já é dia 4 em UTC; 00:00 do dia 4 fica de fora.
  const counted = [await done('2026-08-03T12:00:00.000Z'), await done('2026-08-04T02:30:00.000Z', { final: 7000n })];
  await done('2026-08-04T03:00:00.000Z');
  await done('2026-08-03T02:59:00.000Z');
  await done('2026-08-03T13:00:00.000Z', { state: 'CONFIRMADO' });
  await done('2026-08-03T13:00:00.000Z', { origin: 'waitlist', price: 8000n, discount: 0n });

  const asked: (readonly string[])[] = [];
  const deps = (getChargedIdleFee?: () => Promise<bigint>): IdleRuleDeps => ({
    tenant: s.deps.tenant,
    platform: env.spaces.platform,
    ports: { ...env.ports, payments: getChargedIdleFee ? { getChargedIdleFee: async (i) => (asked.push(i.appointmentIds), getChargedIdleFee()) } : undefined },
  });
  const today = { from: '2026-08-03', to: '2026-08-03' };
  const results = await idleResults(deps(async () => 1340n), s.tenantId, s.businessId, today);
  expect(results).toEqual({ ...today, sent: offers.length, accepted: 1, completed: 2, revenue_cents: 13_400n, discount_cents: 3200n, fee_cents: 1340n });
  expect(asked.map((ids) => [...ids].sort())).toEqual([[...counted].sort()]);

  // Sem resposta da 012 a taxa fica nula, nunca zero; num período vazio, nem pergunta.
  expect((await idleResults(deps(() => Promise.reject(new Error('fora do ar'))), s.tenantId, s.businessId, today)).fee_cents).toBeNull();
  expect((await idleResults(deps(), s.tenantId, s.businessId, today)).fee_cents).toBeNull();
  const before = { from: '2026-07-01', to: '2026-07-02' };
  expect(await idleResults(deps(async () => 1n), s.tenantId, s.businessId, before)).toEqual({ ...before, sent: 0, accepted: 0, completed: 0, revenue_cents: 0n, discount_cents: 0n, fee_cents: 0n });

  const other = await seedOffers(env, 0);
  await expect(idleResults(deps(), other.tenantId, s.businessId, today)).rejects.toMatchObject({ status: 404 });
});

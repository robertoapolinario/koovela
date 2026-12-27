import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { addAppointment, optIn, seedIdle, type IdleSeed } from '../__tests__/idle-seed.ts';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { FREE_STARTS, startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { acceptOffer, getOffer } from '../offers/accept.ts';
import { expireOffers } from '../offers/rounds.ts';
import { idleScanJob } from './scanner.ts';

/** T027 (spec 014, US4; REQ-FIL-030 a 036 e 061): quem recebe a oferta de horário ocioso, com qual preço e quando. */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv({ withRedis: true });
}, 180_000);
afterAll(() => env?.stop());

const HOUR = 3_600_000;
const got = async (s: IdleSeed) => (await s.idleOffers()).map((o) => o.consumerId);
const accept = (s: IdleSeed, o: { readonly consumerId: string; readonly offerId: string }) =>
  acceptOffer(s.offerDeps, { tenantId: s.tenantId, consumerId: o.consumerId, offerId: o.offerId, channel: 'consumer_web', correlationId: newId() });
const business = (s: IdleSeed, over: object) => env.state.businessesByTenant.set(s.tenantId, env.state.businessesByTenant.get(s.tenantId)!.map((b) => ({ ...b, ...over })));

describe('quem recebe', () => {
  it('até três clientes por horário, com o preço com desconto e os canais aceitos; os próximos quando o prazo acaba', async () => {
    const s = await seedIdle(env, 5);
    expect(await s.scan()).toBe(3);
    const offers = await s.idleOffers();
    expect(offers.map((o) => o.consumerId).sort()).toEqual(s.visitors.slice(0, 3).sort());
    expect(offers[0]).toMatchObject({ state: 'sent', start: FREE_STARTS[0], expires: '2026-08-03T13:15:00.000Z', price: 6400 });
    expect((await s.events('scheduling.slot_offer.sent.v1'))[0]).toMatchObject({ kind: 'idle', discount_bps: 2000, price_cents: 6400, channels: ['push'], group_starts: [FREE_STARTS[0]] });

    // Dentro do prazo, ninguém mais recebe aquele horário.
    s.clock.now = new Date(s.clock.now.getTime() + 14 * 60_000);
    expect(await s.scan()).toBe(0);

    s.clock.now = new Date(s.clock.now.getTime() + 60_000);
    expect(await expireOffers({ tenant: s.deps.tenant, now: () => s.clock.now }, s.tenantId)).toBe(3);
    expect(await s.scan()).toBe(2);
    expect((await got(s)).sort()).toEqual([...s.visitors].sort());

    // Nunca duas ofertas do mesmo horário para a mesma pessoa (REQ-FIL-061).
    s.clock.now = new Date(s.clock.now.getTime() + 16 * 60_000);
    await expireOffers({ tenant: s.deps.tenant, now: () => s.clock.now }, s.tenantId);
    expect(await s.scan()).toBe(0);
  });

  it('só com consentimento, atendido na filial no prazo da regra ou na fila dela', async () => {
    const s = await seedIdle(env, 1);
    await s.rule({ eligible_since_days: 90 });
    const [noConsent, old, otherBranch, waiting] = [newId(), newId(), newId(), newId()];
    const recent = new Date(s.clock.now.getTime() - 24 * HOUR);
    await addAppointment(s, noConsent, { state: 'CONCLUIDO', start: recent });
    for (const id of [old, otherBranch, waiting]) await optIn(s, id);
    await addAppointment(s, old, { state: 'CONCLUIDO', start: new Date(s.clock.now.getTime() - 91 * 24 * HOUR) });
    await addAppointment(s, otherBranch, { state: 'CONCLUIDO', start: recent, branchId: newId() });
    // Na fila, mas para outro dia: não disputa este horário e pode receber a oferta.
    const { joinWaitlist } = await import('../waitlist/entry.ts');
    await joinWaitlist(s.deps, s.join({ consumerId: waiting, periodFrom: '2026-08-06', periodTo: '2026-08-07' }));
    expect(await s.scan()).toBe(2);
    expect((await got(s)).sort()).toEqual([s.visitors[0]!, waiting].sort());
  });

  it('fora: limite de futuros, limite da semana, pacote, ocupado naquela hora e quem cancelou o próprio horário', async () => {
    const s = await seedIdle(env, 5);
    const [full, weekly, packaged, busy, cancelled] = s.visitors as [string, string, string, string, string];
    const start = new Date(FREE_STARTS[0]);
    const { tenant } = s.deps;
    await tenant.insertInto('scheduling_consumer_future_counter').values({ business_id: uuidToBin(s.businessId), consumer_id: uuidToBin(full), future_count: 5 }).execute();
    for (const day of [1, 2]) {
      const at = new Date(s.clock.now.getTime() - day * 24 * HOUR);
      await tenant
        .insertInto('scheduling_slot_offer')
        .values({
          offer_id: uuidToBin(newId()), offer_group_id: uuidToBin(newId()), kind: 'idle', business_id: uuidToBin(s.businessId), branch_id: uuidToBin(s.branchId), professional_id: uuidToBin(s.proId), start_at: new Date(at.getTime() + HOUR),
          end_at: new Date(at.getTime() + 2 * HOUR), item_kind: 'service', item_id: uuidToBin(s.itemId), consumer_id: uuidToBin(weekly), entry_id: null, round: 1, sent_at: at, expires_at: at, state: 'expired', updated_at: at, discount_bps: 2000, price_cents: 6400n,
        })
        .execute();
    }
    await addAppointment(s, packaged, { state: 'CONCLUIDO', start: new Date(s.clock.now.getTime() - HOUR), frozen: { balance_account_id: newId(), balance_reservation_id: newId() } });
    await addAppointment(s, busy, { state: 'CONFIRMADO', start, proId: newId() });
    await addAppointment(s, cancelled, { state: 'CANCELADO_USUARIO', start });
    expect(await s.scan()).toBe(0);

    // Uma semana depois da primeira oferta, o limite da semana libera a pessoa.
    s.clock.now = new Date(s.clock.now.getTime() + 60_000);
    await tenant.updateTable('scheduling_slot_offer').set({ sent_at: new Date(s.clock.now.getTime() - 8 * 24 * HOUR) }).where('consumer_id', '=', uuidToBin(weekly)).execute();
    expect(await s.scan()).toBe(1);
    expect((await got(s)).filter((id) => id !== weekly)).toEqual([]);
  });
});

describe('quando e o quê', () => {
  it('respeita antecedência, dias, faixas, serviços e profissionais da regra', async () => {
    const s = await seedIdle(env, 1);
    const never = [
      { lead_min_hours: 5 },
      { lead_min_hours: 2, lead_max_hours: 3 },
      { lead_max_hours: 48, weekdays: [2, 3, 4] },
      { weekdays: [], time_windows: [{ from: '10:00', to: '14:00' }] },
      { time_windows: [], service_ids: [newId()] },
      { service_ids: [], professional_ids: [newId()] },
    ];
    for (const patch of never) {
      await s.rule(patch);
      expect(await s.scan(), JSON.stringify(patch)).toBe(0);
    }
    await s.rule({ lead_min_hours: 2, weekdays: [1], time_windows: [{ from: '14:00', to: '15:00' }], service_ids: [s.itemId], professional_ids: [s.proId] });
    expect(await s.scan()).toBe(1);
  });

  it('a fila daquele horário recebe primeiro; depois dela, a oferta com desconto', async () => {
    const s = await seedIdle(env, 1, { waiting: 1 });
    expect(await s.scan()).toBe(0);
    // A vaga foi anotada para a rodada da fila, que oferece sem desconto.
    const { runDueRounds } = await import('../offers/rounds.ts');
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(1);
    expect(await s.scan()).toBe(0);
    s.clock.now = new Date(s.clock.now.getTime() + 15 * 60_000);
    await runDueRounds(s.rounds, s.tenantId);
    expect(await s.scan()).toBe(1);
    expect(await got(s)).toEqual(s.visitors);
  });

  it('com a fila desligada no tenant, ela não segura o horário', async () => {
    const s = await seedIdle(env, 1, { waiting: 1 });
    expect(await s.scan({ waitlistOn: false })).toBe(1);
  });

  it('não sai no silêncio, com a regra desligada, sem preço fixo nem em saúde, mesmo com regra antiga ligada', async () => {
    const s = await seedIdle(env, 1);
    const day = s.clock.now;
    s.clock.now = new Date('2026-08-03T10:30:00.000Z');
    expect(await s.scan()).toBe(0);
    s.clock.now = day;

    await s.rule({ enabled: false });
    expect(await s.scan()).toBe(0);
    await s.rule();

    const service = env.state.services.get(s.itemId)!;
    env.state.services.set(s.itemId, { ...service, price_kind: 'from' });
    expect(await s.scan()).toBe(0);
    env.state.services.set(s.itemId, service);

    business(s, { health_restrictions: true });
    expect(await s.scan()).toBe(0);
    business(s, { health_restrictions: false });
    expect(await s.scan()).toBe(1);
  });

  it('horário a menos de 2 h, quando a plataforma permite, dá 5 minutos para aceitar', async () => {
    const { planIdleOffers } = await import('./plan.ts');
    const now = new Date('2026-08-03T16:00:00.000Z');
    const slot = { professionalId: newId(), start: new Date(FREE_STARTS[0]), end: new Date(FREE_STARTS[1]) };
    const candidate = { consumerId: newId(), itemKind: 'service' as const, itemId: newId(), lastOfferAt: null, lastVisitAt: null, refuses: () => false };
    expect(planIdleOffers({ now, candidates: [candidate], slotsOf: () => [slot], live: [] })[0]?.expiresAt).toEqual(new Date('2026-08-03T16:05:00.000Z'));
  });

  it('a tarefa periódica só olha tenants liberados, e um com problema não para os outros', async () => {
    const [ok, off, broken] = [await seedIdle(env, 1), await seedIdle(env, 1), await seedIdle(env, 1)];
    const job = idleScanJob({
      spaces: () => env.spaces,
      ports: () => ({ ...env.ports, tenancy: { ...env.ports.tenancy, getTenantState: async (i) => { if (i.tenantId === broken.tenantId) throw new Error('fora do ar'); return 'active'; } } }),
      released: async (t) => [ok.tenantId, broken.tenantId].includes(t),
      waitlistOn: async () => true,
      now: () => ok.clock.now,
    });
    await expect(job.run(env.spaces.platform)).rejects.toThrow('fora do ar');
    expect([await ok.idleOffers(), await off.idleOffers(), await broken.idleOffers()].map((o) => o.length)).toEqual([1, 0, 0]);
  });
});

describe('aceite', () => {
  it('três aceites simultâneos: um vence, com o preço com desconto congelado; os outros veem que a vaga foi preenchida', async () => {
    for (let round = 0; round < 5; round += 1) {
      const s = await seedIdle(env, 3);
      await s.scan();
      const offers = await s.idleOffers();
      const view = await getOffer(s.offerDeps, { tenantId: s.tenantId, consumerId: offers[0]!.consumerId, offerId: offers[0]!.offerId });
      expect(view).toMatchObject({ discount_bps: 2000, price: { amount_cents: 6400 } });

      const results = await Promise.allSettled(offers.map((o) => accept(s, o)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected').map((r) => (r.reason as { code?: string }).code)).toEqual(['offer.slot_already_filled', 'offer.slot_already_filled']);
      const winner = offers[results.findIndex((r) => r.status === 'fulfilled')]!;
      const drafts = await s.deps.tenant.selectFrom('scheduling_appointment').select(['origin', 'origin_ref', 'price_snapshot_cents', 'idle_discount_cents']).where('state', '=', 'RASCUNHO').execute();
      expect(drafts.map((d) => ({ ...d, price_snapshot_cents: Number(d.price_snapshot_cents), idle_discount_cents: Number(d.idle_discount_cents) }))).toEqual([
        { origin: 'idle_offer', origin_ref: winner.offerId, price_snapshot_cents: 6400, idle_discount_cents: 1600 },
      ]);
    }
  });

  it('com a regra desligada depois do aviso, a oferta que já saiu ainda vale; toque repetido devolve a mesma reserva', async () => {
    const s = await seedIdle(env, 1);
    await s.scan();
    await s.rule({ enabled: false });
    const [offer] = await s.idleOffers();
    const first = await accept(s, offer!);
    expect((await accept(s, offer!)).appointment_id).toBe(first.appointment_id);
    expect(first.price).toMatchObject({ amount_cents: 6400 });
  });
});

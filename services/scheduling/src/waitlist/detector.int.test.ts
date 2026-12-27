import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { OFFER_NOW, seedOffers, type OfferSeed } from '../__tests__/offers-seed.ts';
import { ownerCaller, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { FREE_STARTS, startWaitlistEnv } from '../__tests__/waitlist-seed.ts';
import { expireAppointmentDrafts } from '../appointments/expire.ts';
import { updateSchedulingSettings } from '../availability/settings.ts';
import { cancelAppointment } from '../appointments/cancel.ts';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { testNoteCrypto } from '../crypto.ts';
import { acceptOffer, dismissOffer, getOffer, listOpenOffers } from '../offers/accept.ts';
import { runDueRounds } from '../offers/rounds.ts';
import { joinWaitlist, leaveWaitlist, listTenantWaitlist } from './entry.ts';
import { waitlistAutoCloseConsumer } from './runtime.ts';
import { setWaitlistSettings } from './settings.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
}, 180_000);
afterAll(async () => env?.stop());

const minutes = (n: number) => new Date(OFFER_NOW.getTime() + n * 60_000);
const accept = (s: OfferSeed, consumerId: string, offerId: string, startAt?: string) => acceptOffer(s.offerDeps, { tenantId: s.tenantId, consumerId, offerId, startAt, channel: 'consumer_web', correlationId: newId() });
const people = (s: OfferSeed, from: number, to: number) => s.queue.slice(from, to).map((q) => q.consumerId);

describe('vaga oferecida à fila (T015; REQ-FIL-010 a 016)', () => {
  it('avisa as três primeiras, com 15 minutos; ao vencer, as seguintes, até acabar a fila', async () => {
    const s = await seedOffers(env, 5);
    expect(await s.freed()).toBe('applied');
    const first = await s.offers();
    expect(first.map((o) => o.consumerId)).toEqual(people(s, 0, 3));
    expect(first.every((o) => o.round === 1 && o.expires === minutes(15).toISOString())).toBe(true);
    expect(await s.events('scheduling.slot_offer.sent.v1')).toHaveLength(3);

    // Antes do prazo, nada novo sai.
    s.clock.now = minutes(14);
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(0);

    s.clock.now = minutes(15);
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(2);
    const second = await s.offers();
    expect(second.slice(0, 3).every((o) => o.state === 'expired')).toBe(true);
    expect(second.slice(3).map((o) => [o.consumerId, o.round])).toEqual(people(s, 3, 5).map((c) => [c, 2]));

    // Quem não respondeu continua na fila.
    expect((await listTenantWaitlist(s.offerDeps as never, s.tenantId, s.queue[0]!.consumerId))[0]?.state).toBe('active');
    s.clock.now = minutes(30);
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(0);
    expect(await s.deps.tenant.selectFrom('scheduling_slot_opening').selectAll().execute()).toEqual([]);
  });

  it('dá 5 minutos quando o horário começa em menos de 2 h, e respeita a antecedência mínima', async () => {
    const s = await seedOffers(env, 4);
    await updateSchedulingSettings({ tenant: s.deps.tenant }, ownerCaller(s.tenantId), { business_id: s.businessId, min_lead_min: 30 });
    s.clock.now = new Date('2026-08-03T15:30:00.000Z');
    await s.freed();
    expect((await s.offers())[0]?.expires).toBe('2026-08-03T15:35:00.000Z');

    const late = await seedOffers(env, 1);
    late.clock.now = new Date('2026-08-03T16:59:30.000Z');
    await late.freed();
    expect(await late.offers()).toEqual([]);
  });

  it('o mesmo cancelamento avisado por dois eventos gera uma rodada só (T050)', async () => {
    const s = await seedOffers(env, 5);
    await s.freed();
    await s.freed({ type: 'scheduling.policy.slot_freed_late.v1' });
    expect(await s.offers()).toHaveLength(3);
    const eventId = newId();
    await s.freed({ eventId });
    expect(await s.freed({ eventId })).toBe('duplicate');
    expect(await s.offers()).toHaveLength(3);
  });

  it('escala nova, reserva vencida e reserva solta também abrem vaga', async () => {
    for (const type of ['workforce.availability.changed.v1', 'scheduling.hold.expired.v1', 'scheduling.hold.released.v1']) {
      const s = await seedOffers(env, 1);
      await s.freed({ type });
      expect(await s.offers(), type).toHaveLength(1);
    }
  });

  it('só oferece a quem o serviço cabe inteiro, com preparo e limpeza, no profissional e no período pedidos', async () => {
    const s = await seedOffers(env, 1);
    env.state.services.set(s.itemId, { ...env.state.services.get(s.itemId)!, cleanup_min: 10 });
    await s.freed();
    expect(await s.offers()).toEqual([]);

    const other = await seedOffers(env, 0);
    const otherPro = newId();
    const eligible = env.state.eligibleByBranchItem.get(`${other.branchId}:service:${other.itemId}`)!;
    env.state.eligibleByBranchItem.set(`${other.branchId}:service:${other.itemId}`, [...eligible, { ...eligible[0]!, professional_id: otherPro, display_name: 'Bia' }]);
    await joinWaitlist(other.deps, other.join({ professionalId: otherPro }));
    await joinWaitlist(other.deps, other.join({ periodFrom: '2026-08-04' }));
    await joinWaitlist(other.deps, other.join({ dayWindow: { from: '08:00', to: '11:59' } }));
    await other.freed();
    expect(await other.offers()).toEqual([]);
  });

  it('vários horários livres saem num aviso só, com até três opções; aceitar uma dispensa as outras', async () => {
    const s = await seedOffers(env, 1, { until: '2026-08-03T19:00:00.000Z' });
    await s.freed();
    const offers = await s.offers();
    expect(offers).toHaveLength(3);
    expect(new Set(offers.map((o) => o.group)).size).toBe(1);
    const consumerId = s.queue[0]!.consumerId;
    const view = await getOffer(s.offerDeps, { tenantId: s.tenantId, consumerId, offerId: offers[0]!.offerId });
    expect(view.options.map((o) => o.start_at)).toEqual(offers.map((o) => o.start));
    expect(view).toMatchObject({ item_name: 'Corte', business_name: 'Studio Bela', price: { amount_cents: 8000 }, deposit: null });

    const draft = await accept(s, consumerId, offers[0]!.offerId, offers[1]!.start);
    expect(draft).toMatchObject({ state: 'RASCUNHO', start_at: offers[1]!.start });
    expect((await s.offers()).map((o) => o.state)).toEqual(['declined', 'accepted', 'declined']);
    expect(await listOpenOffers(s.offerDeps, s.tenantId, consumerId)).toEqual([]);
  });

  it('quem cancelou o horário não recebe a vaga dele', async () => {
    const s = await seedOffers(env, 2);
    const canceller = s.queue[0]!.consumerId;
    const draft = await createDraftAppointment(s.offerDeps, {
      tenantId: s.tenantId, slug: s.slug, consumerId: canceller, branchId: s.branchId, itemKind: 'service', itemId: s.itemId, professionalId: s.proId,
      startIso: FREE_STARTS[0], src: 'direct', channel: 'consumer_web', correlationId: newId(),
    });
    const life = { tenantFor: () => s.deps.tenant, projections: env.spaces.projections, ports: env.ports, noteCrypto: testNoteCrypto(), now: () => s.clock.now };
    await confirmMyAppointment(life, { appointmentId: draft.appointment_id, consumerId: canceller, correlationId: newId() });
    await cancelAppointment(life, { appointmentId: draft.appointment_id, actorType: 'consumer', actorId: canceller, tenantId: s.tenantId, correlationId: newId() });
    await s.freed();
    expect((await s.offers()).map((o) => o.consumerId)).toEqual([s.queue[1]!.consumerId]);
  });

  it('não oferece a quem está no limite de agendamentos futuros', async () => {
    const s = await seedOffers(env, 2);
    const full = { business_id: uuidToBin(s.businessId), consumer_id: uuidToBin(s.queue[0]!.consumerId) };
    await s.deps.tenant.insertInto('scheduling_consumer_future_counter').values({ ...full, future_count: 5 }).onDuplicateKeyUpdate({ future_count: 5 }).execute();
    await s.freed();
    expect((await s.offers()).map((o) => o.consumerId)).toEqual([s.queue[1]!.consumerId]);
  });

  it('oferta automática desligada, filial pausada ou negócio suspenso: nada sai', async () => {
    const off = await seedOffers(env, 1);
    await setWaitlistSettings({ tenant: off.deps.tenant, tenancy: env.ports.tenancy }, ownerCaller(off.tenantId), { business_id: off.businessId, auto_offer_enabled: false });
    await off.freed();
    expect(await off.offers()).toEqual([]);

    const paused = await seedOffers(env, 1);
    const [business] = env.state.businessesByTenant.get(paused.tenantId)!;
    env.state.businessesByTenant.set(paused.tenantId, [{ ...business!, branches: business!.branches.map((b) => ({ ...b, state: 'paused' as const })) }]);
    await paused.freed();
    expect(await paused.offers()).toEqual([]);

    const suspended = await seedOffers(env, 1);
    env.state.tenantState = 'suspended';
    try {
      await suspended.freed();
    } finally {
      env.state.tenantState = 'active';
    }
    expect(await suspended.offers()).toEqual([]);
  });

  it('no silêncio, a vaga distante só abre a rodada às 8h (D60)', async () => {
    const s = await seedOffers(env, 1);
    s.clock.now = new Date('2026-08-03T01:00:00.000Z'); // domingo, 22h
    await s.freed();
    expect(await s.offers()).toEqual([]);
    s.clock.now = new Date('2026-08-03T10:59:00.000Z');
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(0);
    s.clock.now = new Date('2026-08-03T11:00:00.000Z');
    expect(await runDueRounds(s.rounds, s.tenantId)).toBe(1);
    expect((await s.offers())[0]?.expires).toBe('2026-08-03T11:15:00.000Z');
  });

  it('reserva aceita que vence sem pagamento devolve a vaga às pessoas seguintes', async () => {
    const s = await seedOffers(env, 4);
    await s.freed();
    const [first] = await s.offers();
    await accept(s, first!.consumerId, first!.offerId);
    expect((await s.offers()).map((o) => o.state)).toEqual(['accepted', 'lost', 'lost']);
    await runDueRounds(s.rounds, s.tenantId);
    expect(await s.offers()).toHaveLength(3);

    s.clock.now = minutes(11);
    expect(await expireAppointmentDrafts(s.offerDeps, s.tenantId)).toBe(1);
    await s.freed({ type: 'scheduling.hold.expired.v1' });
    expect((await s.offers()).at(-1)).toMatchObject({ consumerId: s.queue[3]!.consumerId, round: 2, state: 'sent' });
  });

  it('dispensar mantém a pessoa na fila; quando todas dispensam, as seguintes recebem sem esperar o prazo', async () => {
    const s = await seedOffers(env, 4);
    await s.freed();
    for (const o of await s.offers()) await dismissOffer(s.offerDeps, { tenantId: s.tenantId, consumerId: o.consumerId, offerId: o.offerId, correlationId: newId() });
    expect(await s.events('scheduling.slot_offer.declined.v1')).toHaveLength(3);
    await s.freed({ type: 'scheduling.slot_offer.declined.v1' });
    expect((await s.offers()).at(-1)).toMatchObject({ consumerId: s.queue[3]!.consumerId, state: 'sent' });
    expect(await listTenantWaitlist(s.offerDeps as never, s.tenantId, s.queue[0]!.consumerId)).toHaveLength(1);
  });

  it('sair da fila encerra a oferta que ainda corria', async () => {
    const s = await seedOffers(env, 1);
    await s.freed();
    await leaveWaitlist(s.deps, { tenantId: s.tenantId, ...s.queue[0]!, correlationId: newId() });
    expect((await s.offers())[0]?.state).toBe('declined');
  });

  it('confirmar a vaga aceita encerra a entrada como atendida, com origem fila de espera', async () => {
    const s = await seedOffers(env, 1);
    await s.freed();
    const [offer] = await s.offers();
    const draft = await accept(s, offer!.consumerId, offer!.offerId);
    const row = await s.deps.tenant.selectFrom('scheduling_appointment').select(['origin', 'origin_ref']).where('appointment_id', '=', uuidToBin(draft.appointment_id)).executeTakeFirstOrThrow();
    expect(row).toEqual({ origin: 'waitlist', origin_ref: offer!.offerId });
    await waitlistAutoCloseConsumer(() => env.spaces).handle(null, {
      event_id: newId(), event_type: 'scheduling.appointment.confirmed.v1', tenant_id: s.tenantId, correlation_id: newId(), occurred_at: s.clock.now.toISOString(),
      data: { appointment_id: draft.appointment_id, consumer_id: offer!.consumerId, business_id: s.businessId, item_kind: 'service', item_id: s.itemId, start_at: draft.start_at, timezone: 'America/Sao_Paulo' },
    } as unknown as Envelope);
    expect(await s.events('scheduling.waitlist_entry.fulfilled.v1')).toHaveLength(1);
    expect(await s.events('scheduling.waitlist_entry.closed_auto.v1')).toHaveLength(0);
  });
});

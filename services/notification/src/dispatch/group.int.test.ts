import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { offerUnsubscribeSecret, verifyOfferUnsubscribe, type OfferChannel } from '@koovela/platform-crypto';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { DeviceStore } from '../devices/devices.ts';
import { schedulingConsumers } from '../events/consumers.ts';
import { slotOffersTopology } from '../events/slot-offers.ts';
import { InboxStore } from '../inbox/inbox.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import type { DeliverDeps } from './deliver.ts';
import { NotificationDispatcher, type DispatchEventInput } from './dispatch.ts';

/** Grupo de cada aviso (T049; D60, REQ-NOT-013, CONST 5): a oferta com desconto é promocional, a vaga da fila é essencial. */
const MORNING = new Date('2026-08-03T13:00:00.000Z');
const NIGHT = new Date('2026-08-04T01:00:00.000Z');

describe('grupo lido do catálogo', () => {
  const world = (now: Date) => {
    const sent: string[] = [];
    const ok = (channel: string) => async () => (sent.push(channel), {}) as never;
    const dispatcher = new NotificationDispatcher({ email: { name: 'e', send: ok('email') }, sms: { name: 's', send: ok('sms') }, push: { send: ok('push') } as never, whatsapp: { sendTemplate: ok('whatsapp') } as never, now: () => now });
    return { sent, dispatcher };
  };
  const input = (typeCode: string): DispatchEventInput => ({ eventId: newId(), tenantId: newId(), recipientId: newId(), typeCode, variables: { businessName: 'Studio Bela' }, destinations: { whatsapp: '+5511931110001' }, whatsappEnabled: true });

  it('promoção nunca sai por WhatsApp; a vaga da fila sai', async () => {
    const promo = world(MORNING);
    expect(await promo.dispatcher.dispatch(input('idle_slot_offer'))).toEqual({ dispatched: true, channel: 'inbox' });
    expect(promo.sent).toEqual([]);
    const essential = world(MORNING);
    expect(await essential.dispatcher.dispatch(input('waitlist_slot_available'))).toEqual({ dispatched: true, channel: 'whatsapp' });
  });

  it('no silêncio, a promoção não sai; o essencial sai', async () => {
    const w = world(NIGHT);
    expect(await w.dispatcher.dispatch(input('idle_slot_offer'))).toEqual({ dispatched: false, reason: 'quiet_hours' });
    expect(w.dispatcher.inboxItems).toEqual([]);
    expect(await w.dispatcher.dispatch(input('waitlist_slot_available'))).toMatchObject({ dispatched: true });
  });
});

describe('oferta de horário ocioso, do evento ao provedor', () => {
  let env: NotificationEnv;
  let spaces: NotificationSpaces;
  beforeAll(async () => {
    env = await startNotificationEnv();
    spaces = env.openSpaces();
  });
  afterAll(() => env?.stop());

  const [BUSINESS, BRANCH, ITEM, PRO] = [newId(), newId(), newId(), newId()];
  const SECRET = offerUnsubscribeSecret('k'.repeat(32));
  const PROFILE = 'https://app.koovela.com/perfil/notificacoes?sair=';

  function world(over: { health?: boolean; now?: Date; secret?: string | null } = {}) {
    const sms: { body: string }[] = [];
    const email: { subject: string; text: string; html: string }[] = [];
    const push = new FakePushProvider();
    const deps: DeliverDeps = {
      spaces,
      ports: {
        contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', email: 'bia@example.com', pre_registered: false }),
        businesses: async () => [{ business_id: BUSINESS, name: 'Studio Bela', health_restrictions: over.health ?? false, branches: [{ branch_id: BRANCH, name: 'Pinheiros', timezone: 'America/Sao_Paulo' }] }],
        itemName: async () => 'Corte',
        professionalName: async ({ professionalId }) => (professionalId === PRO ? 'Júlia' : null),
        appointmentState: async () => null,
      },
      links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series', offer: 'https://app.koovela.com/oferta', offerUnsubscribe: PROFILE },
      senders: {
        push,
        sms: { name: 'sms', send: async (m) => (sms.push(m), { provider: 'sms', providerMessageId: m.ref }) },
        email: { name: 'email', send: async (m: (typeof email)[number] & { ref: string }) => (email.push(m), { id: m.ref }) } as never,
      },
      ...(over.secret === null ? {} : { offerUnsubscribeSecret: SECRET }),
      now: () => over.now ?? MORNING,
    };
    return { sms, email, push, handle: (e: Envelope) => schedulingConsumers(() => deps).find((c) => c.topology === slotOffersTopology)!.handle(undefined as never, e) };
  }

  const offer = (tenantId: string, consumerId: string, channels: OfferChannel[], over: Record<string, unknown> = {}) =>
    createEnvelope({
      event_type: 'scheduling.slot_offer.sent.v1',
      tenant_id: tenantId,
      actor: { type: 'system', id: 'system:idle' },
      correlation_id: newId(),
      data: {
        offer_id: newId(), offer_group_id: newId(), kind: 'idle', consumer_id: consumerId, business_id: BUSINESS, branch_id: BRANCH, professional_id: PRO, item_kind: 'service', item_id: ITEM,
        start_at: '2026-08-03T18:30:00.000Z', end_at: '2026-08-03T19:00:00.000Z', expires_at: '2026-08-03T13:15:00.000Z', discount_bps: 2000, round: 1, group_starts: ['2026-08-03T18:30:00.000Z'], price_cents: 4800, channels, ...over,
      },
    });
  const inbox = async (consumerId: string) => (await new InboxStore(spaces.global).list(consumerId)).items;
  const ids = async () => [await env.provision(), newId()] as const;

  it('usa só os canais aceitos: por SMS, com o preço, o prazo, o link da oferta e o de sair', async () => {
    const [tenantId, consumerId] = await ids();
    await new DeviceStore(spaces.global).register(consumerId, { channel: 'push', address: 'ExponentPushToken[ocioso-sms]' });
    const w = world();
    const event = offer(tenantId, consumerId, ['sms']);
    expect(await w.handle(event)).toBe('sent');
    expect(w.sms).toHaveLength(1);
    expect(w.email).toEqual([]);
    expect(JSON.stringify(w.push)).not.toContain('Vaga');
    const { body } = w.sms[0]!;
    const link = `https://app.koovela.com/oferta/${(event.data as { offer_id: string }).offer_id}`;
    expect(body).toContain('Vaga hoje às 15:30 com Júlia. Corte (Studio Bela) por R$ 48,00 (-20%). Reserve em até 15 min.');
    expect(body).toContain(` ${link} Sair: ${PROFILE}`);
    expect(verifyOfferUnsubscribe(body.split(PROFILE)[1]!, SECRET)).toEqual({ tenantId, consumerId, businessId: BUSINESS, channel: 'sms' });
    expect(await inbox(consumerId)).toMatchObject([{ type_code: 'idle_slot_offer', title: 'Vaga hoje às 15:30 com Júlia', body: 'Corte (Studio Bela) por R$ 48,00 (-20%). Reserve até 10:15.', manage_url: link }]);
  });

  it('por push, o texto da prévia da regra; por e-mail, o link de sair daquele estabelecimento', async () => {
    const [tenantId, consumerId] = await ids();
    await new DeviceStore(spaces.global).register(consumerId, { channel: 'push', address: 'ExponentPushToken[ocioso-push]' });
    const w = world();
    await w.handle(offer(tenantId, consumerId, ['push']));
    expect(JSON.stringify(w.push)).toContain('Vaga hoje às 15:30 com Júlia');
    expect([w.sms, w.email]).toEqual([[], []]);

    const other = newId();
    await w.handle(offer(tenantId, other, ['email'], { price_cents: null, start_at: '2026-08-04T18:30:00.000Z', group_starts: ['2026-08-04T18:30:00.000Z'] }));
    expect(w.email).toHaveLength(1);
    expect(w.email[0]!.subject).toBe('Vaga amanhã às 15:30 com Júlia — Studio Bela');
    expect(w.email[0]!.text).toContain('com 20% de desconto');
    expect(verifyOfferUnsubscribe(w.email[0]!.html.split('sair=')[1]!.split('"')[0]!, SECRET)).toMatchObject({ consumerId: other, channel: 'email' });
  });

  it('não sai em saúde, no silêncio, depois do prazo nem sem canal aceito', async () => {
    const [tenantId, consumerId] = await ids();
    const later = { expires_at: '2026-08-04T01:15:00.000Z' };
    const cases = [
      [world({ health: true }), offer(tenantId, consumerId, ['sms'])],
      [world({ now: NIGHT }), offer(tenantId, consumerId, ['sms'], later)],
      [world({ now: new Date('2026-08-03T13:15:00.000Z') }), offer(tenantId, consumerId, ['sms'])],
      [world(), offer(tenantId, consumerId, [])],
    ] as const;
    for (const [w, e] of cases) {
      await w.handle(e);
      expect([w.sms, w.email]).toEqual([[], []]);
    }
    expect(await inbox(consumerId)).toEqual([]);
  });

  it('sem poder assinar o link de sair, não manda por SMS nem por e-mail', async () => {
    const [tenantId, consumerId] = await ids();
    const w = world({ secret: null });
    expect(await w.handle(offer(tenantId, consumerId, ['sms', 'email']))).toBe('inbox_only');
    expect([w.sms, w.email]).toEqual([[], []]);
  });
});

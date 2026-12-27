import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { DeviceStore } from '../devices/devices.ts';
import type { DeliverDeps } from '../dispatch/deliver.ts';
import { InboxStore } from '../inbox/inbox.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { schedulingConsumers } from './consumers.ts';
import { slotOffersTopology } from './slot-offers.ts';

/** Da vaga ofertada pela 014 até o provedor (REQ-FIL-015, D60: aviso essencial, sem depender de opt-in). */
let env: NotificationEnv;
let spaces: NotificationSpaces;
beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});
afterAll(() => env?.stop());

const [BUSINESS, BRANCH, ITEM] = [newId(), newId(), newId()];
const NOW = new Date('2026-08-03T13:00:00.000Z');
const STARTS = ['2026-08-03T17:00:00.000Z', '2026-08-03T17:30:00.000Z', '2026-08-03T18:00:00.000Z'];

function world(over: { health?: boolean; now?: Date } = {}) {
  const sms: { body: string }[] = [];
  const push = new FakePushProvider();
  const deps: DeliverDeps = {
    spaces,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', email: null, pre_registered: false }),
      businesses: async () => [{ business_id: BUSINESS, name: 'Studio Bela', health_restrictions: over.health ?? false, branches: [{ branch_id: BRANCH, name: 'Pinheiros', timezone: 'America/Sao_Paulo' }] }],
      itemName: async () => 'Corte',
      appointmentState: async () => null,
    },
    links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series', offer: 'https://app.koovela.com/oferta' },
    senders: { push, sms: { name: 'sms', send: async (m) => (sms.push(m), { provider: 'sms', providerMessageId: m.ref }) } },
    now: () => over.now ?? NOW,
  };
  return { sms, push, handle: (e: Envelope) => schedulingConsumers(() => deps).find((c) => c.topology === slotOffersTopology)!.handle(undefined as never, e) };
}

/** Um evento por horário, todos do mesmo aviso, como a 014 publica. */
function sent(tenantId: string, consumerId: string, starts: readonly string[] = STARTS) {
  const group = newId();
  return starts.map((start) =>
    createEnvelope({
      event_type: 'scheduling.slot_offer.sent.v1',
      tenant_id: tenantId,
      actor: { type: 'system', id: 'system:waitlist' },
      correlation_id: newId(),
      data: { offer_id: newId(), offer_group_id: group, kind: 'waitlist', consumer_id: consumerId, business_id: BUSINESS, branch_id: BRANCH, professional_id: newId(), item_kind: 'service', item_id: ITEM, start_at: start, end_at: start, expires_at: '2026-08-03T13:15:00.000Z', discount_bps: null, round: 1, group_starts: starts },
    }),
  );
}
const inbox = async (consumerId: string) => (await new InboxStore(spaces.global).list(consumerId)).items;

it('três horários viram um aviso só, com o prazo e o link, por SMS e na central', async () => {
  const [tenantId, consumerId] = [await env.provision(), newId()];
  const w = world();
  const events = sent(tenantId, consumerId);
  for (const e of [...events, events[0]!]) await w.handle(e);
  expect(w.sms).toHaveLength(1);
  const link = `https://app.koovela.com/oferta/${(events[0]!.data as { offer_id: string }).offer_id}`;
  expect(w.sms[0]!.body).toContain('Abriu uma vaga: Corte (Studio Bela) em 03/08 às 14:00.');
  expect(w.sms[0]!.body.length).toBeLessThanOrEqual(160);
  expect(w.sms[0]!.body.endsWith(link)).toBe(true);
  expect(await inbox(consumerId)).toMatchObject([{ type_code: 'waitlist_slot_available', manage_url: link, body: 'Abriu uma vaga: Corte (Studio Bela) em 03/08 às 14:00. Há mais 2 horários. Aceite até 10:15.' }]);
});

it('com o app, vai por push com a oferta para abrir a tela', async () => {
  const [tenantId, consumerId] = [await env.provision(), newId()];
  await new DeviceStore(spaces.global).register(consumerId, { channel: 'push', address: 'ExponentPushToken[fila]' });
  const w = world();
  const [event] = sent(tenantId, consumerId, STARTS.slice(0, 1));
  expect(await w.handle(event!)).toBe('sent');
  expect(w.sms).toEqual([]);
  expect(JSON.stringify(w.push)).toContain((event!.data as { offer_id: string }).offer_id);
});

it('em saúde, o serviço não aparece', async () => {
  const [tenantId, consumerId] = [await env.provision(), newId()];
  const w = world({ health: true });
  await w.handle(sent(tenantId, consumerId)[0]!);
  expect(w.sms).toHaveLength(1);
  expect(JSON.stringify([w.sms, await inbox(consumerId)])).not.toContain('Corte');
});

it('depois do prazo, o aviso atrasado não sai', async () => {
  const [tenantId, consumerId] = [await env.provision(), newId()];
  const w = world({ now: new Date('2026-08-03T13:15:00.000Z') });
  expect(await w.handle(sent(tenantId, consumerId)[0]!)).toBe('skipped');
  expect(w.sms).toEqual([]);
  expect(await inbox(consumerId)).toEqual([]);
});

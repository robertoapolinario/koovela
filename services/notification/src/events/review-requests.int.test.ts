import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import { DeviceStore } from '../devices/devices.ts';
import type { DeliverDeps } from '../dispatch/deliver.ts';
import { InboxStore } from '../inbox/inbox.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { schedulingConsumers } from './consumers.ts';
import { reviewRequestsTopology } from './review-requests.ts';

/** Do pedido de avaliação da 016 até o provedor (REQ-AVA-002; D66: push, e-mail e central, sem SMS). */
let env: NotificationEnv;
let spaces: NotificationSpaces;
beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});
afterAll(() => env?.stop());

function world(contact: { email: string | null }) {
  const sms: unknown[] = [];
  const email: { to: string; subject: string; text: string }[] = [];
  const push = new FakePushProvider();
  const state = { value: 'CONCLUIDO' };
  const deps: DeliverDeps = {
    spaces,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', pre_registered: false, ...contact }),
      businesses: async () => [{ business_id: newId(), name: 'Studio Bela', health_restrictions: false, branches: [] }],
      itemName: async () => 'Depilação íntima',
      appointmentState: async () => state.value,
    },
    links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series', review: 'https://app.koovela.com/avaliar' },
    senders: {
      push,
      sms: { name: 'sms', send: async (m) => (sms.push(m), { provider: 'sms', providerMessageId: m.ref }) },
      email: { name: 'email', send: async (m) => (email.push(m), { id: m.ref }) },
    },
  };
  const handle = (e: Envelope) => schedulingConsumers(() => deps).find((c) => c.topology === reviewRequestsTopology)!.handle(undefined as never, e);
  return { sms, email, push, state, handle };
}
const due = (tenantId: string, consumerId: string, appointmentId: string, reminder = false) =>
  createEnvelope({ event_type: 'engagement.review_request.due.v1', tenant_id: tenantId, actor: { type: 'system', id: 'svc-engagement' }, correlation_id: newId(), data: { appointment_id: appointmentId, consumer_id: consumerId, reminder } });
const inbox = async (consumerId: string) => (await new InboxStore(spaces.global).list(consumerId)).items;

it('sem app, o pedido vai por e-mail com o link direto, e fica na central com o link', async () => {
  const [tenantId, consumerId, appointmentId] = [await env.provision(), newId(), newId()];
  const w = world({ email: 'bia@example.com' });
  const event = due(tenantId, consumerId, appointmentId);
  await w.handle(event);
  await w.handle(event);
  expect(w.email).toHaveLength(1);
  expect(w.email[0]?.text).toContain(`https://app.koovela.com/avaliar/${appointmentId}`);
  expect(w.email[0]?.subject).toContain('Studio Bela');
  expect(w.sms).toEqual([]);
  expect(await inbox(consumerId)).toMatchObject([{ type_code: 'review_request', manage_url: `https://app.koovela.com/avaliar/${appointmentId}` }]);
  // O serviço pode ser discreto: não entra em nenhum texto.
  expect(JSON.stringify([w.email, await inbox(consumerId)])).not.toContain('Depilação');
});

it('com o app, vai por push; sem app nem e-mail, fica só na central e nunca vira SMS', async () => {
  const [tenantId, withApp, bare] = [await env.provision(), newId(), newId()];
  await new DeviceStore(spaces.global).register(withApp, { channel: 'push', address: 'ExponentPushToken[abc]' });
  const w = world({ email: null });
  expect(await w.handle(due(tenantId, withApp, newId(), true))).toBe('sent');
  expect((await inbox(withApp)).map((i) => i.type_code)).toEqual(['review_request_reminder']);
  expect(await w.handle(due(tenantId, bare, newId()))).toBe('inbox_only');
  expect(w.sms).toEqual([]);
});

it('atendimento que deixou de estar concluído não recebe o pedido', async () => {
  const [tenantId, consumerId] = [await env.provision(), newId()];
  const w = world({ email: 'bia@example.com' });
  w.state.value = 'NO_SHOW';
  expect(await w.handle(due(tenantId, consumerId, newId()))).toBe('skipped');
  expect(w.email).toEqual([]);
  expect(await inbox(consumerId)).toEqual([]);
});

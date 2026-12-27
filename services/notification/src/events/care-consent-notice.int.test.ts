import { afterAll, beforeAll, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver.ts';
import { InboxStore } from '../inbox/inbox.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { careConsentsTopology } from './care-consents.ts';
import { schedulingConsumers } from './consumers.ts';

let env: NotificationEnv;
let spaces: NotificationSpaces;

beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});

afterAll(() => env?.stop());

it('pedido de consentimento busca o link único na hora do envio sem gravar o token na central, e revogação avisa a equipe', async () => {
  const [tenantId, consumerId, businessId, requestId, ownerId] = [await env.provision(), newId(), newId(), newId(), newId()];
  const sms: { to: string; body: string }[] = [];
  const email: { to: string; subject: string; text: string }[] = [];
  const push = new FakePushProvider();
  const linkCalls: string[] = [];
  const secretToken = 'tok_unica_nao_pode_vazar_em_evento_ou_inbox_001';

  const deps: DeliverDeps = {
    spaces,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', email: 'bia@example.com', pre_registered: false }),
      businesses: async () => [{ business_id: businessId, name: 'Clínica Luz', health_restrictions: true, branches: [{ branch_id: newId(), name: 'Matriz', timezone: 'America/Sao_Paulo' }] }],
      itemName: async () => null,
      appointmentState: async () => null,
      careConsentLink: async (_t, id) => {
        linkCalls.push(id);
        return { token: secretToken, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() };
      },
    },
    staff: {
      recipients: async () => [{ person_id: ownerId, role: 'owner', name: 'Dra. Carla', email: 'carla@clinica.test' }],
    },
    links: {
      manage: 'https://app.koovela.com/a',
      series: 'https://app.koovela.com/series',
      careConsent: 'https://app.koovela.com/a/consentimento',
      staffReviews: { manager: 'https://painel.koovela.com/reviews', professional: 'https://painel.koovela.com/pro/profile/reviews' },
    },
    senders: {
      push,
      sms: { name: 'sms', send: async (m) => (sms.push({ to: m.to, body: m.body }), { provider: 'sms', providerMessageId: m.ref }) },
      email: { name: 'email', send: async (m) => (email.push({ to: m.to, subject: m.subject, text: m.text }), { id: m.ref }) },
    },
  };

  const handle = (e: Envelope) => schedulingConsumers(() => deps).find((c) => c.topology === careConsentsTopology)!.handle(undefined as never, e);

  const requested = createEnvelope({
    event_type: 'engagement.care_consent.requested.v1',
    tenant_id: tenantId,
    actor: { type: 'system', id: 'svc-engagement' },
    correlation_id: newId(),
    data: { request_id: requestId, consumer_id: consumerId, business_id: businessId, state: 'requested', expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), channel: 'notice_link' },
  });

  await handle(requested);
  await handle(requested);
  expect(linkCalls).toEqual([requestId]);
  // Sem app instalado, o canal prioritário é SMS com o link único (constituição [C1]).
  expect(sms).toHaveLength(1);
  expect(sms[0]?.body).toContain(`https://app.koovela.com/a/consentimento/${secretToken}`);
  expect(sms[0]?.body).toContain('Clínica Luz');

  const inboxItems = (await new InboxStore(spaces.global).list(consumerId)).items;
  expect(inboxItems).toHaveLength(1);
  expect(inboxItems[0]?.type_code).toBe('care_consent_notice');
  expect(JSON.stringify(inboxItems)).not.toContain(secretToken);

  const revoked = createEnvelope({
    event_type: 'engagement.care_consent.revoked.v1',
    tenant_id: tenantId,
    actor: { type: 'user', id: consumerId },
    correlation_id: newId(),
    data: { request_id: requestId, consumer_id: consumerId, business_id: businessId, state: 'revoked', channel: 'web' },
  });
  await handle(revoked);
  expect(email.some((m) => m.to === 'carla@clinica.test' && m.subject.includes('Clínica Luz'))).toBe(true);
});

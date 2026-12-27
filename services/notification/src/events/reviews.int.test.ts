import { afterAll, beforeAll, expect, it } from 'vitest';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { StaffContact } from '../clients/staff.ts';
import { deliverMessage, type DeliverDeps } from '../dispatch/deliver.ts';
import { InboxStore } from '../inbox/inbox.ts';
import { dueMessageIds } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { schedulingConsumers } from './consumers.ts';
import { lowRatingsTopology, reviewRepliesTopology } from './reviews.ts';

/** Do evento da 016 até o provedor (REQ-AVA-021; D66: sem SMS). */
let env: NotificationEnv;
let spaces: NotificationSpaces;
beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});
afterAll(() => env?.stop());

const person = (role: StaffContact['role'], email: string): StaffContact => ({ person_id: newId(), role, name: 'Pessoa', email });

function world(recipients: StaffContact[] = []) {
  const branchId = newId();
  const sms: unknown[] = [];
  const email: { to: string; subject: string; text: string }[] = [];
  const state = { recipients, down: false, now: new Date('2026-11-28T14:00:00Z') };
  const deps: DeliverDeps = {
    spaces,
    now: () => state.now,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', pre_registered: false, email: 'bia@sintetico.test' }),
      businesses: async () => [{ business_id: newId(), name: 'Studio Bela', health_restrictions: false, branches: [{ branch_id: branchId, name: 'Pinheiros', timezone: 'America/Sao_Paulo' }] }],
      itemName: async () => 'Depilação íntima',
      appointmentState: async () => 'CONCLUIDO',
    },
    staff: { recipients: async () => state.recipients },
    links: {
      manage: 'https://koovela.com/a',
      series: 'https://app.koovela.com/series',
      review: 'https://app.koovela.com/avaliar',
      staffReviews: { manager: 'https://painel.koovela.com/reviews', professional: 'https://painel.koovela.com/pro/profile/reviews' },
    },
    senders: {
      sms: { name: 'sms', send: async (m) => (sms.push(m), { provider: 'sms', providerMessageId: m.ref }) },
      email: {
        name: 'email',
        send: async (m) => {
          if (state.down) throw Object.assign(new Error('fora do ar'), { code: 'ECONNREFUSED' });
          email.push(m);
          return { id: m.ref };
        },
      },
    },
  };
  const consumers = schedulingConsumers(() => deps);
  const handle = (e: Envelope) => consumers.find((c) => c.topology.bindings.includes(e.event_type) && [lowRatingsTopology, reviewRepliesTopology].includes(c.topology))!.handle(undefined as never, e);
  const reviewed = (tenantId: string, change: 'submitted' | 'edited', lowRating: boolean, reviewId = newId()) =>
    event(tenantId, `engagement.review.${change}.v1`, { review_id: reviewId, appointment_id: newId(), business_id: newId(), branch_id: branchId, professional_id: newId(), rating: lowRating ? 2 : 5, visibility: 'public', low_rating: lowRating });
  return { sms, email, state, deps, handle, reviewed };
}
const event = (tenantId: string, eventType: string, data: Record<string, unknown>) => createEnvelope({ event_type: eventType, tenant_id: tenantId, actor: { type: 'system', id: 'svc-engagement' }, correlation_id: newId(), data });

it('a resposta do estabelecimento avisa o consumidor uma vez, com o link da avaliação e sem o texto', async () => {
  const [tenantId, consumerId, appointmentId] = [await env.provision(), newId(), newId()];
  const w = world();
  const e = event(tenantId, 'engagement.review_reply.posted.v1', { review_id: newId(), appointment_id: appointmentId, consumer_id: consumerId });
  await w.handle(e);
  await w.handle(e);
  expect(w.email).toHaveLength(1);
  expect(w.email[0]?.text).toBe(`Studio Bela respondeu à sua avaliação. Ver a resposta: https://app.koovela.com/avaliar/${appointmentId}`);
  expect((await new InboxStore(spaces.global).list(consumerId)).items).toMatchObject([{ type_code: 'review_reply', manage_url: `https://app.koovela.com/avaliar/${appointmentId}` }]);
  expect(w.sms).toEqual([]);
});

it('nota baixa avisa Proprietário, Gerente e Colaborador, cada um com o link da sua tela', async () => {
  const tenantId = await env.provision();
  const w = world([person('owner', 'dona@sintetico.test'), person('manager', 'gerente@sintetico.test'), person('professional', 'julia@sintetico.test')]);
  await w.handle(w.reviewed(tenantId, 'submitted', true));
  expect(w.email.map((m) => [m.to, m.text.split(': ').at(-1)])).toEqual([
    ['dona@sintetico.test', 'https://painel.koovela.com/reviews'],
    ['gerente@sintetico.test', 'https://painel.koovela.com/reviews'],
    ['julia@sintetico.test', 'https://painel.koovela.com/pro/profile/reviews'],
  ]);
  expect(w.email[0]?.subject).toBe('Avaliação com nota baixa — Studio Bela');
  expect(w.sms).toEqual([]);
});

it('3 estrelas ou mais não avisa; baixar a nota na edição avisa, e uma vez só por avaliação', async () => {
  const [tenantId, reviewId] = [await env.provision(), newId()];
  const w = world([person('owner', 'dona@sintetico.test')]);
  await w.handle(w.reviewed(tenantId, 'submitted', false, reviewId));
  expect(w.email).toEqual([]);
  const lowered = w.reviewed(tenantId, 'edited', true, reviewId);
  for (const e of [lowered, lowered, w.reviewed(tenantId, 'edited', true, reviewId)]) await w.handle(e);
  expect(w.email).toHaveLength(1);
});

it('com o provedor fora do ar, a tarefa periódica entrega depois; quem saiu do negócio nesse meio-tempo não recebe', async () => {
  const tenantId = await env.provision();
  const [stays, leaves] = [person('owner', 'dona@sintetico.test'), person('manager', 'ex@sintetico.test')];
  const w = world([stays, leaves]);
  w.state.down = true;
  expect(await w.handle(w.reviewed(tenantId, 'submitted', true))).toBe('retry');
  expect(w.email).toEqual([]);
  Object.assign(w.state, { down: false, recipients: [stays], now: new Date(w.state.now.getTime() + 60_000) });
  const due = await dueMessageIds(spaces.tenant(tenantId), w.state.now);
  const results = [];
  for (const id of due) results.push(await deliverMessage(w.deps, tenantId, id));
  expect(results.sort()).toEqual(['sent', 'skipped']);
  expect(w.email.map((m) => m.to)).toEqual(['dona@sintetico.test']);
});

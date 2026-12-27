import { afterAll, beforeAll, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver.ts';
import { InboxStore } from '../inbox/inbox.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { schedulingConsumers } from './consumers.ts';

/** Da retenção e da decisão da moderação até o provedor (spec 016, REQ-AVA-031 e 033; D66: sem SMS). */
let env: NotificationEnv;
let spaces: NotificationSpaces;
beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});
afterAll(() => env?.stop());

async function world() {
  const [tenantId, consumerId, appointmentId, businessId, branchId] = [await env.provision(), newId(), newId(), newId(), newId()];
  const now = new Date('2026-11-28T14:00:00Z');
  await spaces
    .tenant(tenantId)
    .insertInto('notification_appointment_ref')
    .values({
      appointment_id: uuidToBin(appointmentId), consumer_id: uuidToBin(consumerId), business_id: uuidToBin(businessId), branch_id: uuidToBin(branchId), item_kind: 'service', item_id: uuidToBin(newId()),
      start_at: now, timezone: 'America/Sao_Paulo', state: 'CONCLUIDO', last_event_at: now,
    })
    .execute();
  const email: { to: string; subject: string; text: string }[] = [];
  const sms: unknown[] = [];
  const deps: DeliverDeps = {
    spaces,
    now: () => now,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', pre_registered: false, email: 'bia@sintetico.test' }),
      businesses: async () => [{ business_id: businessId, name: 'Studio Bela', health_restrictions: false, branches: [{ branch_id: branchId, name: 'Pinheiros', timezone: 'America/Sao_Paulo' }] }],
      itemName: async () => 'Depilação íntima',
      appointmentState: async () => 'CONCLUIDO',
    },
    staff: { recipients: async ({ professionalId }) => (professionalId ? [] : [{ person_id: ownerId, role: 'owner', name: 'Dona', email: 'dona@sintetico.test' }]) },
    links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series', review: 'https://app.koovela.com/avaliar', staffReviews: { manager: 'https://painel.koovela.com/reviews', professional: 'https://painel.koovela.com/pro' } },
    senders: {
      sms: { name: 'sms', send: async (m) => (sms.push(m), { provider: 'sms', providerMessageId: m.ref }) },
      email: { name: 'email', send: async (m) => (email.push(m), { id: m.ref }) },
    },
  };
  const ownerId = newId();
  /** Entrega duas vezes, como o RabbitMQ pode fazer. */
  const handle = async (type: string, data: Record<string, unknown>) => {
    const e = createEnvelope({ event_type: type, tenant_id: tenantId, actor: { type: 'system', id: 'svc-engagement' }, correlation_id: newId(), data: { review_id: newId(), appointment_id: appointmentId, branch_id: branchId, ...data } });
    const consumer = schedulingConsumers(() => deps).find((c) => c.topology.bindings.includes(type));
    for (let i = 0; i < 2; i += 1) await consumer?.handle(undefined as never, e);
  };
  return { appointmentId, consumerId, email, sms, handle };
}

it('avaliação retida: o autor recebe o motivo e o caminho para corrigir, uma vez, sem SMS', async () => {
  const w = await world();
  await w.handle('engagement.review.held.v1', { hold_reason: 'personal_data' });
  expect(w.email).toHaveLength(1);
  expect(w.email[0]).toMatchObject({ to: 'bia@sintetico.test', subject: 'Sua avaliação está em análise — Studio Bela' });
  expect(w.email[0]?.text).toContain('dados pessoais');
  expect(w.email[0]?.text).toContain(`https://app.koovela.com/avaliar/${w.appointmentId}`);
  expect((await new InboxStore(spaces.global).list(w.consumerId)).items).toMatchObject([{ type_code: 'review_held' }]);
  expect(w.sms).toEqual([]);
});

it.each([
  ['publish', 'foi liberada', 'foi liberada'],
  ['keep', 'mantê-la', 'continua publicada'],
  ['remove', 'foi removida', 'removida da sua página'],
])('decisão "%s": os dois lados recebem o resultado e o motivo, uma vez cada', async (decision, toAuthor, toBusiness) => {
  const w = await world();
  const reason = "Custa R$ 50 e não ofende: $& é só texto.";
  await w.handle('engagement.review_report.decided.v1', { report_id: null, decision, reason });
  expect(w.email.map((m) => m.to)).toEqual(['bia@sintetico.test', 'dona@sintetico.test']);
  expect(w.email[0]?.text).toContain(toAuthor);
  expect(w.email[1]?.text).toContain(toBusiness);
  for (const m of w.email) expect(m.text).toContain(`Motivo: ${reason}`);
  expect(w.email[1]?.text).toContain('https://painel.koovela.com/reviews');
  expect(w.sms).toEqual([]);
});

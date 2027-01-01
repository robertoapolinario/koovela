import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakePushProvider } from '@koovela/platform-push';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from '../dispatch/deliver-types.ts';
import { dispatchDueJob } from '../dispatch/due-job.ts';
import { schedulingConsumers } from '../events/consumers.ts';
import { appointmentsTopology } from '../events/appointments.ts';
import { notificationPlugin } from '../plugin.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

/** Limite diário e cota de SMS (T049, REQ-NOT-062/063), da tela G22 e do evento da agenda até o provedor. */
const HOUR = 3_600_000;
const [businessId, branchId, ownerId, managerId] = [newId(), newId(), newId(), newId()];
let env: NotificationEnv;
let spaces: NotificationSpaces;

beforeAll(async () => {
  env = await startNotificationEnv();
  spaces = env.openSpaces();
});
afterAll(async () => env?.stop());

function world(contactEmail: string | null = null) {
  const w = { sms: [] as string[], emails: [] as { to: string; text: string }[], state: 'CONFIRMADO', now: undefined as Date | undefined };
  const deps: DeliverDeps = {
    spaces,
    ports: {
      contact: async () => ({ name: 'Bia Lima', phone: '+5511931110001', email: contactEmail, pre_registered: false }),
      businesses: async () => [{ business_id: businessId, name: 'Studio Bela', health_restrictions: false, branches: [{ branch_id: branchId, name: 'Paulista', timezone: 'America/Sao_Paulo', address_full: null }] }],
      itemName: async () => 'Corte',
      appointmentState: async () => w.state,
    },
    staff: {
      recipients: async () => [
        { person_id: ownerId, role: 'owner', name: 'Dona', email: 'dona@ex.test' },
        { person_id: managerId, role: 'manager', name: 'Gerente', email: 'gerente@ex.test' },
      ],
    },
    links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series', staffUsage: 'https://painel.koovela.com/settings/notifications/usage' },
    senders: {
      push: new FakePushProvider(),
      sms: { name: 'sms-teste', send: async (m) => (w.sms.push(m.body), { provider: 'sms-teste', providerMessageId: m.ref }) },
      email: { name: 'email-teste', send: async (m) => (w.emails.push({ to: m.to, text: m.text }), { id: m.ref }) },
    },
    now: () => w.now ?? new Date(),
  };
  return Object.assign(w, { deps });
}
type World = ReturnType<typeof world>;

const appointments = (w: World) => schedulingConsumers(() => w.deps).find((c) => c.topology.queue === appointmentsTopology.queue)!;

/** O evento da 009 chega ao consumidor do `workers`. */
async function happens(w: World, tenantId: string, name: 'confirmed' | 'cancelled_by_business', start = new Date(Date.now() + 96 * HOUR)): Promise<void> {
  w.state = name === 'confirmed' ? 'CONFIRMADO' : 'CANCELADO_ESTABELECIMENTO';
  const event = createEnvelope({
    event_type: `scheduling.appointment.${name}.v1`,
    tenant_id: tenantId,
    actor: { type: 'user', id: newId() },
    correlation_id: newId(),
    data: {
      appointment_id: newId(), business_id: businessId, branch_id: branchId, consumer_id: newId(), professional_id: newId(), item_kind: 'service', item_id: newId(),
      from_state: 'RASCUNHO', to_state: w.state, start_at: start.toISOString(), end_at: new Date(start.getTime() + HOUR).toISOString(), timezone: 'America/Sao_Paulo',
      origin: 'link', rescheduled_from_id: null, recorded_offline: false, reason_code: null,
    },
  });
  await appointments(w).handle(null as never, event);
}

/** A Gestão grava o limite pela G22. */
async function setLimit(daily: number): Promise<void> {
  const app = Fastify({ logger: false });
  await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });
  const res = await app.inject({
    method: 'PUT',
    url: '/v1/admin/notification/limits',
    headers: { ...actorHeaders('platform_admin', newId()), [ROLES_HEADER]: 'sre' },
    payload: { daily_sms_max: daily, failover_threshold_pct: 10 },
  });
  await app.close();
  expect(res.statusCode).toBe(200);
}

const messages = (tenantId: string) => spaces.tenant(tenantId).selectFrom('notification_message').select(['type_code', 'state', 'attempts', 'next_attempt_at']).orderBy('created_at').orderBy('id').execute();

describe('notification — limite diário e cota de SMS', () => {
  it('acima do limite, o aviso comum espera o dia seguinte e o urgente sai', async () => {
    await setLimit(2);
    const tenantId = await env.provision();
    const w = world();
    await happens(w, tenantId, 'confirmed');
    await happens(w, tenantId, 'confirmed');
    expect(w.sms).toHaveLength(2);

    await happens(w, tenantId, 'confirmed');
    expect(w.sms).toHaveLength(2);
    const held = (await messages(tenantId)).find((m) => m.state === 'queued');
    expect(held).toMatchObject({ type_code: 'appointment_confirmed', attempts: 0 });
    // A virada do dia em UTC cai no silêncio da filial (21 h); sai às 8 h de lá.
    const until = held!.next_attempt_at!;
    expect(until.getTime()).toBeGreaterThan(Date.now());
    expect(until.toISOString().slice(11, 16)).toBe('11:00');

    await happens(w, tenantId, 'cancelled_by_business');
    expect(w.sms).toHaveLength(3);
    expect(w.sms[2]).toContain('Cancelado');

    // No dia seguinte a tarefa de envio entrega o que esperava, uma vez só.
    w.state = 'CONFIRMADO';
    await spaces.tenant(tenantId).updateTable('notification_usage_daily').set({ sent_count: 0 }).execute();
    w.now = new Date(until.getTime() + 1000);
    await dispatchDueJob(() => w.deps).run(env.root);
    await dispatchDueJob(() => w.deps).run(env.root);
    expect(w.sms).toHaveLength(4);
  });

  it('com e-mail verificado, troca de canal em vez de esperar', async () => {
    await setLimit(0);
    const tenantId = await env.provision();
    const w = world('bia@ex.test');
    await happens(w, tenantId, 'confirmed');
    expect(w.sms).toHaveLength(0);
    expect(w.emails.map((e) => e.to)).toEqual(['bia@ex.test']);
    expect(await messages(tenantId)).toMatchObject([{ state: 'sent' }]);
  });

  it('se o atendimento acontece antes de o SMS poder sair, fica só na central de avisos', async () => {
    await setLimit(0);
    const tenantId = await env.provision();
    const w = world();
    await happens(w, tenantId, 'confirmed', new Date(Date.now() + HOUR));
    expect(await messages(tenantId)).toMatchObject([{ state: 'skipped' }]);
  });

  it('o limite próprio do tenant vale sobre o geral', async () => {
    await setLimit(0);
    const tenantId = await env.provision();
    await spaces.global
      .insertInto('notification_limit')
      .values({ id: uuidToBin(newId()), scope: 'tenant', scope_id: tenantId, channel: 'sms', daily_limit: 5, monthly_limit: 100, updated_by: 'teste' })
      .execute();
    const w = world();
    await happens(w, tenantId, 'confirmed');
    expect(w.sms).toHaveLength(1);
  });

  it('a 80% da cota do mês, avisa só o Proprietário e uma vez', async () => {
    await setLimit(500);
    const tenantId = await env.provision();
    await spaces.global
      .insertInto('notification_limit')
      .values({ id: uuidToBin(newId()), scope: 'tenant', scope_id: tenantId, channel: 'sms', daily_limit: 50, monthly_limit: 5, updated_by: 'teste' })
      .execute();
    const w = world();
    for (let i = 0; i < 3; i += 1) await happens(w, tenantId, 'confirmed');
    await dispatchDueJob(() => w.deps).run(env.root);
    expect(w.emails).toHaveLength(0);

    for (let i = 0; i < 2; i += 1) await happens(w, tenantId, 'confirmed');
    await dispatchDueJob(() => w.deps).run(env.root);
    await dispatchDueJob(() => w.deps).run(env.root);
    expect(w.emails).toHaveLength(1);
    expect(w.emails[0]).toMatchObject({ to: 'dona@ex.test' });
    expect(w.emails[0]!.text).toContain('Foram 4 de 5 SMS.');
    expect(w.emails[0]!.text).toContain('/settings/notifications/usage');
  });
});

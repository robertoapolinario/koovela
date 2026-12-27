import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakePushProvider, FakeWebPushProvider } from '@koovela/platform-push';
import { amqpPublisher, assertTopology, connect, consume, createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { startRabbit, type StartedRabbitMQContainer } from '@koovela/testing/containers';
import type { ConsumerContact, NotificationPorts } from '../clients/ports.ts';
import { DeviceStore } from '../devices/devices.ts';
import type { DeliverDeps } from '../dispatch/deliver.ts';
import { dispatchDue, dispatchDueJob } from '../dispatch/due-job.ts';
import { appointmentsTopology, applyAppointmentEvent, SERIES_WIDE_REASONS } from '../events/appointments.ts';
import { schedulingConsumers } from '../events/consumers.ts';
import { applySeriesEvent, seriesTopology } from '../events/series.ts';
import { InboxStore } from '../inbox/inbox.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { queueMessage, STUCK_AFTER_MS } from '../messages/messages.ts';
import { notificationPlugin } from '../plugin.ts';
import { DbPreferencesStore } from '../preferences/db-preferences.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import { startNotificationEnv, type NotificationEnv } from './notification-env.ts';

/**
 * Dos eventos da 009 e da 013 até o provedor (REQ-NOT-014/031/033/060; spec 013, T045), com MySQL e
 * RabbitMQ reais. Só os provedores e as APIs dos outros domínios são de mentira.
 */
const HOUR = 3_600_000;
const [businessId, branchId, serviceId] = [newId(), newId(), newId()];

let env: NotificationEnv;
let rabbit: StartedRabbitMQContainer;
let broker: Awaited<ReturnType<typeof connect>>;
type ConfirmChannel = Awaited<ReturnType<typeof broker.createConfirmChannel>>;
let spaces: NotificationSpaces;
const channels: ConfirmChannel[] = [];
/** Mensagens entregues pela fila e ainda em tratamento. */
let inFlight = 0;

/** O mundo fora do domínio: contatos, negócio, estado na 009 e o que cada provedor recebeu. */
function world() {
  const contacts = new Map<string, ConsumerContact>();
  const states = new Map<string, string>();
  const sms: { to: string; body: string }[] = [];
  const email: { to: string; subject: string; text: string }[] = [];
  const push = new FakePushProvider();
  const browser = new FakeWebPushProvider();
  const fail = { sms: false, email: false, state: false };
  const w = { contacts, states, sms, email, push, browser, fail, health: false, now: undefined as Date | undefined };
  const ports: NotificationPorts = {
    contact: async (id) => contacts.get(id) ?? null,
    businesses: async () => [
      { business_id: businessId, name: 'Studio Bela', health_restrictions: w.health, branches: [{ branch_id: branchId, name: 'Paulista', timezone: 'America/Sao_Paulo', address_full: 'Av. Paulista, 1000' }] },
    ],
    itemName: async () => 'Corte',
    appointmentState: async (_t, id) => {
      if (fail.state) throw new Error('scheduling fora do ar');
      return states.get(id) ?? null;
    },
  };
  const deps = (s: NotificationSpaces = spaces): DeliverDeps => ({
    spaces: s,
    ports,
    links: { manage: 'https://koovela.com/a', series: 'https://app.koovela.com/series' },
    senders: {
      push,
      browser,
      sms: {
        name: 'sms-teste',
        send: async (m) => {
          if (fail.sms) throw Object.assign(new Error('fora do ar'), { code: 'sms_unavailable' });
          sms.push(m);
          return { provider: 'sms-teste', providerMessageId: m.ref };
        },
      },
      email: {
        name: 'email-teste',
        send: async (m) => {
          if (fail.email) throw Object.assign(new Error('fora do ar'), { code: 'email_unavailable' });
          email.push(m);
          return { id: m.ref };
        },
      },
    },
    now: () => w.now ?? new Date(),
  });
  return { ...w, w, deps };
}
type World = ReturnType<typeof world>;

function person(w: World, contact: Partial<ConsumerContact> = {}): string {
  const id = newId();
  w.contacts.set(id, { name: 'Bia Lima', phone: '+5511931110001', email: null, pre_registered: false, ...contact });
  return id;
}

interface AppointmentInput {
  readonly event?: string;
  readonly state?: string;
  readonly start?: Date;
  readonly appointmentId?: string;
  readonly origin?: string;
  readonly from?: string;
  readonly reason?: string;
  readonly at?: Date;
}
function appointmentEvent(w: World, tenantId: string, consumerId: string, i: AppointmentInput = {}): Envelope & { data: { appointment_id: string } } {
  const appointment_id = i.appointmentId ?? newId();
  const to_state = i.state ?? 'CONFIRMADO';
  w.states.set(appointment_id, to_state);
  const start = i.start ?? new Date(Date.now() + 72 * HOUR);
  const e = createEnvelope({
    event_type: `scheduling.appointment.${i.event ?? 'confirmed'}.v1`,
    tenant_id: tenantId,
    actor: { type: 'user', id: newId() },
    correlation_id: newId(),
    data: {
      appointment_id, business_id: businessId, branch_id: branchId, consumer_id: consumerId, professional_id: newId(), item_kind: 'service', item_id: serviceId,
      from_state: 'RASCUNHO', to_state, start_at: start.toISOString(), end_at: new Date(start.getTime() + HOUR).toISOString(), timezone: 'America/Sao_Paulo',
      origin: i.origin ?? 'link', rescheduled_from_id: i.from ?? null, recorded_offline: false, reason_code: i.reason ?? null,
    },
  });
  return { ...e, ...(i.at ? { occurred_at: i.at.toISOString() } : {}) } as never;
}
const seriesEvent = (tenantId: string, name: string, data: Record<string, unknown>): Envelope =>
  createEnvelope({ event_type: `scheduling.${name}.v1`, tenant_id: tenantId, actor: { type: 'system', id: 'scheduling-series' }, correlation_id: newId(), data });

const publish = async (e: Envelope) => {
  const ch = await broker.createConfirmChannel();
  await amqpPublisher(ch).publish('scheduling.events', e.event_type, Buffer.from(JSON.stringify(e)), {}, e.event_id);
  await ch.close();
};
/** Sobe os consumidores como o processo `workers` e devolve como derrubá-los. */
async function startWorker(w: World): Promise<() => Promise<void>> {
  const own = env.openSpaces();
  const ch = await broker.createConfirmChannel();
  channels.push(ch);
  for (const c of schedulingConsumers(() => w.deps(own))) {
    await assertTopology(ch, c.topology);
    await consume(ch, c.topology, async (e) => {
      inFlight += 1;
      try {
        await c.handle(undefined as never, e);
      } finally {
        // Depois do `ack` (ou da nova tentativa), que o consumidor faz na sequência.
        setTimeout(() => (inFlight -= 1), 50);
      }
    });
  }
  return async () => {
    await drained();
    channels.splice(channels.indexOf(ch), 1);
    await ch.close();
  };
}
/** Todas as mensagens anteriores já passaram pelas duas filas. */
async function drained(): Promise<void> {
  const ch = await broker.createConfirmChannel();
  const ready = async () => (await Promise.all([appointmentsTopology, seriesTopology].map((t) => ch.checkQueue(t.queue)))).reduce((n, q) => n + q.messageCount, 0);
  await expect.poll(async () => (await ready()) + inFlight, { timeout: 15_000 }).toBe(0);
  await ch.close();
}
/** Aplica e envia sem passar pela fila: o mesmo tratador que o consumidor usa. */
async function handle(w: World, e: Envelope): Promise<unknown> {
  const topology = e.event_type.startsWith('scheduling.series') ? seriesTopology : appointmentsTopology;
  return schedulingConsumers(() => w.deps()).find((c) => c.topology === topology)!.handle(undefined as never, e);
}

const messages = (tenantId: string) => spaces.tenant(tenantId).selectFrom('notification_message').selectAll().orderBy('created_at').execute();
const reminders = (tenantId: string, appointmentId: string) =>
  spaces.tenant(tenantId).selectFrom('notification_scheduled_reminder').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).orderBy('index').execute();
const deliveries = (tenantId: string) => spaces.tenant(tenantId).selectFrom('notification_delivery').select(['channel', 'provider', 'state', 'failure_reason']).orderBy('created_at').execute();
const inbox = async (consumerId: string) => (await new InboxStore(spaces.global).list(consumerId)).items;

beforeAll(async () => {
  [env, rabbit] = await Promise.all([startNotificationEnv(), startRabbit()]);
  spaces = env.openSpaces();
  broker = await connect(rabbit.getAmqpUrl());
});
afterEach(async () => {
  if (channels.length > 0) await drained();
  for (const ch of channels.splice(0)) await ch.close();
});
afterAll(async () => {
  await broker?.close();
  await Promise.all([rabbit?.stop(), env?.stop()]);
});

describe('um evento de confirmação vira um aviso só', () => {
  it('pela fila, repetido e depois de reiniciar o processo', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const event = appointmentEvent(w, tenantId, consumerId);

    const stop = await startWorker(w);
    await publish(event);
    await publish(event);
    await expect.poll(() => w.sms.length, { timeout: 15_000 }).toBe(1);
    await drained();
    await stop();

    await startWorker(w);
    await publish(event);
    await drained();
    await expect.poll(async () => (await messages(tenantId))[0]?.state, { timeout: 15_000 }).toBe('sent');
    await dispatchDue(w.deps(), tenantId);

    expect(w.sms).toHaveLength(1);
    expect(w.sms[0]!.to).toBe('+5511931110001');
    expect(w.sms[0]!.body).toMatch(/^Bia, confirmado: Corte \(Studio Bela\) em \d\d\/\d\d às \d\d:\d\d\..* https:\/\/koovela\.com\/a\/[\w-]{43}$/);
    expect(w.sms[0]!.body.length).toBeLessThanOrEqual(160);
    expect(await messages(tenantId)).toHaveLength(1);
    expect(await inbox(consumerId)).toHaveLength(1);
    expect(await deliveries(tenantId)).toEqual([{ channel: 'sms', provider: 'sms-teste', state: 'sent', failure_reason: null }]);
  });

  it('evento publicado com o processo parado é entregue quando ele volta', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    await (await startWorker(w))();
    await publish(appointmentEvent(w, tenantId, consumerId));
    expect(w.sms).toHaveLength(0);
    await startWorker(w);
    await expect.poll(() => w.sms.length, { timeout: 15_000 }).toBe(1);
  });

  it('evento malformado vai para a fila morta e não trava os próximos', async () => {
    const w = world();
    const tenantId = await env.provision();
    await startWorker(w);
    const bad = appointmentEvent(w, tenantId, person(w));
    await publish({ ...bad, data: { appointment_id: 'x' } } as Envelope);
    await publish(appointmentEvent(w, tenantId, person(w)));
    await expect.poll(() => w.sms.length, { timeout: 15_000 }).toBe(1);
    const ch = await broker.createConfirmChannel();
    await expect.poll(async () => (await ch.checkQueue(appointmentsTopology.dlq)).messageCount, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await ch.close();
  });

  it('processo que cai antes de enviar: a tarefa periódica de outro processo envia, uma vez', async () => {
    const w = world();
    const tenantId = await env.provision();
    const id = await applyAppointmentEvent(spaces, appointmentEvent(w, tenantId, person(w)));
    expect(id).not.toBeNull();
    expect(w.sms).toHaveLength(0);
    const job = dispatchDueJob(() => w.deps(env.openSpaces()));
    await job.run(env.root);
    await job.run(env.root);
    expect(w.sms).toHaveLength(1);
  });

  it('dois processos disputando a mesma mensagem enviam uma vez', async () => {
    const w = world();
    const tenantId = await env.provision();
    await applyAppointmentEvent(spaces, appointmentEvent(w, tenantId, person(w)));
    await Promise.all([dispatchDue(w.deps(), tenantId), dispatchDue(w.deps(env.openSpaces()), tenantId), dispatchDue(w.deps(env.openSpaces()), tenantId)]);
    expect(w.sms).toHaveLength(1);
  });
});

describe('estado atual e ordem dos eventos (REQ-NOT-031)', () => {
  it('confirmação que chega depois do cancelamento não avisa nem agenda lembrete', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const appointmentId = newId();
    const confirmed = appointmentEvent(w, tenantId, consumerId, { appointmentId, at: new Date(Date.now() - 60_000) });
    const cancelled = appointmentEvent(w, tenantId, consumerId, { appointmentId, event: 'cancelled_by_business', state: 'CANCELADO_ESTABELECIMENTO' });
    await handle(w, cancelled);
    await handle(w, confirmed);
    expect(w.sms.map((m) => m.body)).toEqual([expect.stringMatching(/^Cancelado: /)]);
    expect(await reminders(tenantId, appointmentId)).toHaveLength(0);
  });

  it('confirmação ainda na fila quando o agendamento já foi cancelado na 009: não sai', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const event = appointmentEvent(w, tenantId, consumerId);
    w.states.set(event.data.appointment_id, 'CANCELADO_USUARIO');
    expect(await handle(w, event)).toBe('skipped');
    expect(w.sms).toHaveLength(0);
    expect(await inbox(consumerId)).toHaveLength(0);
  });

  it('009 fora do ar: fica na fila, tenta de novo com espera e chega uma vez', async () => {
    const w = world();
    const tenantId = await env.provision();
    w.fail.state = true;
    expect(await handle(w, appointmentEvent(w, tenantId, person(w)))).toBe('retry');
    w.fail.state = false;
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms).toHaveLength(0);
    w.w.now = new Date(Date.now() + 31_000);
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms).toHaveLength(1);
  });
});

describe('lembretes (REQ-NOT-010/013/014)', () => {
  it('saem uma vez na hora certa; cancelar o agendamento cancela os que faltam e o link', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    // 15:00 em São Paulo: 24 h e 2 h antes ficam fora do silêncio.
    const start = new Date(`${new Date(Date.now() + 72 * HOUR).toISOString().slice(0, 10)}T18:00:00.000Z`);
    const event = appointmentEvent(w, tenantId, consumerId, { start });
    const id = event.data.appointment_id;
    await handle(w, event);
    expect((await reminders(tenantId, id)).map((r) => [r.due_at.toISOString(), r.state])).toEqual([
      [new Date(start.getTime() - 24 * HOUR).toISOString(), 'pending'],
      [new Date(start.getTime() - 2 * HOUR).toISOString(), 'pending'],
    ]);

    w.w.now = new Date(start.getTime() - 24 * HOUR + 1000);
    await Promise.all([dispatchDue(w.deps(), tenantId), dispatchDue(w.deps(env.openSpaces()), tenantId)]);
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms.filter((m) => m.body.startsWith('Lembrete: Corte'))).toHaveLength(1);
    expect(w.sms[1]!.body).toContain('às 15:00');

    const token = /\/a\/([\w-]{43})/.exec(w.sms[1]!.body)![1]!;
    expect(await new DbManageLinkStore(spaces).open(token)).not.toBeNull();
    await handle(w, appointmentEvent(w, tenantId, consumerId, { appointmentId: id, start, event: 'cancelled_by_consumer', state: 'CANCELADO_USUARIO', at: new Date(Date.now() + 1000) }));
    expect((await reminders(tenantId, id)).map((r) => r.state)).toEqual(['sent', 'cancelled']);
    expect(await new DbManageLinkStore(spaces).open(token)).toBeNull();
    w.w.now = new Date(start.getTime() - 2 * HOUR + 1000);
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms.map((m) => m.body.split(':')[0])).toEqual(['Bia, confirmado', 'Lembrete', 'Cancelado']);
  });

  it('depois de uma parada longa, lembrete de horário que já passou não sai', async () => {
    const w = world();
    const tenantId = await env.provision();
    const start = new Date(Date.now() + 72 * HOUR);
    const event = appointmentEvent(w, tenantId, person(w), { start });
    await handle(w, event);
    w.w.now = new Date(start.getTime() + 60_000);
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms).toHaveLength(1);
    expect((await reminders(tenantId, event.data.appointment_id)).every((r) => r.state === 'cancelled')).toBe(true);
  });

  it('remarcar: um aviso só, com o horário novo, e os lembretes passam para ele', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const first = appointmentEvent(w, tenantId, consumerId);
    await handle(w, first);
    const oldId = first.data.appointment_id;
    const start = new Date(`${new Date(Date.now() + 96 * HOUR).toISOString().slice(0, 10)}T19:30:00.000Z`);
    const next = appointmentEvent(w, tenantId, consumerId, { from: oldId, start });
    await handle(w, appointmentEvent(w, tenantId, consumerId, { appointmentId: oldId, event: 'rescheduled', state: 'REAGENDADO', at: new Date(Date.now() + 1000) }));
    await handle(w, next);
    expect(w.sms).toHaveLength(2);
    expect(w.sms[1]!.body).toMatch(/^Remarcado: .* às 16:30/);
    expect((await reminders(tenantId, oldId)).map((r) => r.state)).toEqual(['cancelled', 'cancelled']);
    expect((await reminders(tenantId, next.data.appointment_id)).map((r) => r.state)).toEqual(['pending', 'pending']);
  });
});

describe('canais (REQ-NOT-002/003/040; D60)', () => {
  it('respeita a preferência gravada e só usa e-mail confirmado', async () => {
    const w = world();
    const tenantId = await env.provision();
    const withEmail = person(w, { email: 'bia@example.test' });
    const without = person(w);
    for (const id of [withEmail, without]) await new DbPreferencesStore(spaces.global).setMany(id, { essential: ['email'] });
    await handle(w, appointmentEvent(w, tenantId, withEmail));
    expect(await handle(w, appointmentEvent(w, tenantId, without))).toBe('inbox_only');
    expect(w.sms).toHaveLength(0);
    expect(w.email).toHaveLength(1);
    expect(w.email[0]).toMatchObject({ to: 'bia@example.test', subject: 'Agendamento confirmado — Studio Bela' });
    expect(w.email[0]!.text).toContain('Endereço: Av. Paulista, 1000.');
    expect(await inbox(without)).toHaveLength(1);
  });

  it('SMS recusado: segue para o e-mail e registra os dois resultados', async () => {
    const w = world();
    const tenantId = await env.provision();
    w.fail.sms = true;
    await handle(w, appointmentEvent(w, tenantId, person(w, { email: 'bia@example.test' })));
    expect(w.email).toHaveLength(1);
    expect(await deliveries(tenantId)).toEqual([
      { channel: 'sms', provider: 'sms-teste', state: 'failed', failure_reason: 'sms_unavailable' },
      { channel: 'email', provider: 'email-teste', state: 'sent', failure_reason: null },
    ]);
  });

  it('aparelho com push recebe por ele; token recusado é suspenso e o aviso sai por SMS', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const token = `ExponentPushToken[${newId()}]`;
    await new DeviceStore(spaces.global).register(consumerId, { channel: 'push', address: token });
    await handle(w, appointmentEvent(w, tenantId, consumerId));
    expect(w.push.sent.map((p) => p.token)).toEqual([token]);
    expect(w.sms).toHaveLength(0);
    w.push.markInvalid(token);
    await handle(w, appointmentEvent(w, tenantId, consumerId));
    expect(w.sms).toHaveLength(1);
    expect(await new DeviceStore(spaces.global).listActive(consumerId)).toHaveLength(0);
  });

  it('todos os canais fora: tenta até o limite, sem repetir a central, e termina como falha', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    w.fail.sms = true;
    await handle(w, appointmentEvent(w, tenantId, consumerId));
    for (let i = 0; i < 6; i++) {
      w.w.now = new Date((w.w.now ?? new Date()).getTime() + 10 * 60_000);
      await dispatchDue(w.deps(), tenantId);
    }
    expect((await messages(tenantId)).map((m) => [m.state, Number(m.attempts)])).toEqual([['failed', 5]]);
    expect(await inbox(consumerId)).toHaveLength(1);
  });

  it('processo que caiu no meio do envio: não reenvia o que já podia ter saído', async () => {
    const w = world();
    const tenantId = await env.provision();
    const db = spaces.tenant(tenantId);
    const [mounting, sending] = [person(w), person(w)];
    for (const [consumerId, state] of [[mounting, 'preparing'], [sending, 'sending']] as const) {
      const id = await queueMessage(db, { key: `t:${consumerId}`, typeCode: 'series_paused', consumerId });
      await db.updateTable('notification_message').set({ state, attempts: 1, next_attempt_at: new Date(Date.now() - STUCK_AFTER_MS - 1000) }).where('id', '=', uuidToBin(id!)).execute();
    }
    await dispatchDue(w.deps(), tenantId);
    expect(w.sms).toHaveLength(1);
    const byPerson = new Map((await messages(tenantId)).map((m) => [binToUuid(m.recipient_id), m.state]));
    expect(byPerson.get(mounting)).toBe('sent');
    expect(byPerson.get(sending)).toBe('failed');
  });
});

describe('o que aparece no aviso (REQ-NOT-033)', () => {
  it('negócio de saúde e serviço discreto nunca são citados pelo serviço', async () => {
    const tenantId = await env.provision();
    const healthy = world();
    healthy.w.health = true;
    const consumerId = person(healthy);
    await handle(healthy, appointmentEvent(healthy, tenantId, consumerId));
    await spaces.tenant(tenantId).insertInto('notification_settings').values({ tenant_id: uuidToBin(tenantId), reminders: JSON.stringify([1440, 120]), short_note: null, discreet_service_ids: JSON.stringify([serviceId]) }).execute();
    const other = world();
    await handle(other, appointmentEvent(other, tenantId, person(other)));
    for (const body of [healthy.sms[0]!.body, other.sms[0]!.body, (await inbox(consumerId))[0]!.body]) {
      expect(body).toContain('seu atendimento em Studio Bela');
      expect(body).not.toContain('Corte');
    }
  });
});

describe('link de gestão sem login (REQ-NOT-020/033)', () => {
  it('mostra o agendamento do aviso, sem o nome do serviço quando ele é discreto', async () => {
    const w = world();
    const tenantId = await env.provision();
    const app = Fastify();
    await app.register(notificationPlugin, { spaces, ports: w.deps().ports, gatewayToken: 'g'.repeat(40), unsubscribeSecret: 'u'.repeat(64), webhookSecret: 'w'.repeat(20) });
    const start = new Date(`${new Date(Date.now() + 72 * HOUR).toISOString().slice(0, 10)}T18:00:00.000Z`);
    const event = appointmentEvent(w, tenantId, person(w), { start });
    await handle(w, event);
    const path = `/v1/a/${/\/a\/([\w-]{43})/.exec(w.sms[0]!.body)![1]!}`;
    expect((await app.inject(path)).json()).toMatchObject({
      appointment_id: event.data.appointment_id, business_name: 'Studio Bela', branch_name: 'Paulista', service_name: 'Corte', starts_at: start.toISOString(),
      timezone: 'America/Sao_Paulo', state: 'CONFIRMADO', can_reschedule: false, can_cancel: false,
    });
    w.w.health = true;
    expect((await app.inject(path)).json()).toMatchObject({ business_name: 'Studio Bela', service_name: null });
    await app.close();
  });
});

describe('avisos de série (spec 013, T045)', () => {
  it('cada evento de série avisa uma vez o dono da série, com link para as séries', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w, { email: 'bia@example.test' });
    await new DbPreferencesStore(spaces.global).setMany(consumerId, { essential: ['email'] });
    const series_id = newId();
    const base = { series_id, consumer_id: consumerId, kind: 'service', state: 'active', scope: null, rule_version_id: newId() };
    const planned = { series_id, sequence: 3, appointment_id: null, planned_start: '2027-01-11T13:00:00.000Z' };
    const events = [
      ...['created', 'rule_changed', 'paused', 'resumed', 'paused_for_no_shows', 'awaiting_payment', 'professional_transferred', 'ended'].map((n) => seriesEvent(tenantId, `series.${n}`, base)),
      seriesEvent(tenantId, 'series_occurrence.in_conflict', { ...planned, reason: 'slot_unavailable' }),
      seriesEvent(tenantId, 'series_occurrence.skipped', { ...planned, reason: 'conflict_unresolved' }),
      seriesEvent(tenantId, 'series.price_change_notice', { series_id, consumer_id: consumerId, previous_price_cents: 8000, new_price_cents: 9550, policy_changed: false, new_terms_from: '2027-01-13T14:00:00.000Z' }),
    ];
    await startWorker(w);
    for (const e of events) {
      await publish(e);
      await publish(e);
    }
    await expect.poll(() => w.email.length, { timeout: 20_000 }).toBe(events.length);
    await drained();
    expect(w.email).toHaveLength(events.length);
    expect(new Set(w.email.map((m) => m.subject)).size).toBe(events.length);
    expect(w.email.every((m) => m.text.includes('https://app.koovela.com/series') && m.text.includes('Studio Bela'))).toBe(true);
    const text = (subject: string) => w.email.find((m) => m.subject.startsWith(subject))!.text;
    expect(text('Escolha outro horário')).toContain('11/01 às 10:00');
    expect(text('Mudança na sua série')).toMatch(/13\/01 às 11:00.*sem custo.*de R\$ 80,00 para R\$ 95,50/);
  });

  it('sinal recusado avisa qual vez pode perder o horário (T043)', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w, { email: 'bia@example.test' });
    await new DbPreferencesStore(spaces.global).setMany(consumerId, { essential: ['email'] });
    const series_id = newId();
    await handle(w, seriesEvent(tenantId, 'series.created', { series_id, consumer_id: consumerId, state: 'active' }));
    await handle(w, seriesEvent(tenantId, 'series_occurrence.deposit_declined', { series_id, sequence: 3, appointment_id: newId(), planned_start: '2027-01-11T13:00:00.000Z', reason: 'card_declined' }));
    const mail = w.email.find((m) => m.subject.startsWith('Sinal não cobrado'))!;
    expect(mail.text).toContain('11/01 às 10:00');
    expect(mail.text).toContain('Studio Bela');
    expect(mail.text).toContain('https://app.koovela.com/series');
  });

  it('pausar ou mudar a série inteira não gera um aviso por ocorrência, mas cancela os lembretes', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const event = appointmentEvent(w, tenantId, consumerId, { origin: 'series' });
    const appointmentId = event.data.appointment_id;
    await handle(w, event);
    expect(w.sms).toHaveLength(0);
    expect((await reminders(tenantId, appointmentId)).map((r) => r.state)).toEqual(['pending', 'pending']);
    await handle(w, appointmentEvent(w, tenantId, consumerId, { appointmentId, origin: 'series', event: 'cancelled_by_business', state: 'CANCELADO_ESTABELECIMENTO', reason: 'Pausa da série', at: new Date(Date.now() + 1000) }));
    await handle(w, seriesEvent(tenantId, 'series_occurrence.skipped', { series_id: newId(), sequence: 2, appointment_id: appointmentId, planned_start: '2027-01-11T13:00:00.000Z', reason: 'pause' }));
    expect(w.sms).toHaveLength(0);
    expect((await reminders(tenantId, appointmentId)).map((r) => r.state)).toEqual(['cancelled', 'cancelled']);
  });

  it('os motivos em bloco são os que a 013 grava', async () => {
    const read = (f: string) => readFile(new URL(`../../../scheduling/src/series/${f}`, import.meta.url), 'utf8');
    const source = `${await read('scope.ts')}\n${await read('lifecycle.ts')}`;
    const found = [...source.matchAll(/const (?:SERIES_REASON|LIFECYCLE_REASON|PRICE_NOTICE_END_REASON) = '([^']+)'/g)].map((m) => m[1]!);
    expect(new Set(found)).toEqual(SERIES_WIDE_REASONS);
  });

  it('ocorrência de série desconhecida: usa o dono do agendamento; sem ele, o evento falha e não é dado como lido', async () => {
    const w = world();
    const tenantId = await env.provision();
    const consumerId = person(w);
    const known = appointmentEvent(w, tenantId, consumerId, { origin: 'series' });
    await handle(w, known);
    const planned = { sequence: 2, planned_start: '2027-01-11T13:00:00.000Z', reason: 'conflict_unresolved' };
    await handle(w, seriesEvent(tenantId, 'series_occurrence.skipped', { ...planned, series_id: newId(), appointment_id: known.data.appointment_id }));
    expect(w.sms).toHaveLength(1);

    const series_id = newId();
    const orphan = seriesEvent(tenantId, 'series_occurrence.in_conflict', { ...planned, series_id, appointment_id: null });
    await expect(applySeriesEvent(spaces, orphan)).rejects.toMatchObject({ name: 'SeriesOwnerUnknownError' });
    await handle(w, seriesEvent(tenantId, 'series.created', { series_id, consumer_id: consumerId, state: 'active' }));
    await handle(w, orphan);
    expect(w.sms).toHaveLength(3);
  });
});

describe('isolamento entre tenants (CONST II)', () => {
  it('evento de um tenant não deixa rastro no outro', async () => {
    const w = world();
    const [a, b] = [await env.provision(), await env.provision()];
    await handle(w, appointmentEvent(w, a, person(w)));
    expect(await messages(a)).toHaveLength(1);
    expect(await messages(b)).toHaveLength(0);
    expect(await dispatchDue(w.deps(), b)).toBe(0);
  });
});

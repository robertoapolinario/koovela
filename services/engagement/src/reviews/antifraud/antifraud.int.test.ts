import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { expectContract } from '../../__tests__/contract.ts';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { applyPaymentEvent, paymentsTopology } from '../../events/payments.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { engagementPlugin } from '../../plugin.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';

/** História 5 da spec 016 (T033): equipe que não avalia o próprio negócio e pico de avaliações. MySQL real, da rota à tabela. */
const DAY = 24 * 3_600_000;
const START = new Date('2026-11-27T14:00:00Z');
const MINE = '/v1/consumer/appointments/{appointment_id}/review';

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;
const world = { health: false, now: START };
const businesses = new Set<string>();
/** `consumidor:tenant` de quem também é da equipe. */
const staff = new Set<string>();

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    enabled: () => true,
    now: () => world.now,
    names: { professionalName: async () => 'Bia Lopes' },
    ports: {
      consumer: async (consumerId, tenantId) => ({ name: 'Ana Souza', pre_registered: false, tenant_staff: staff.has(`${consumerId}:${tenantId}`) }),
      businesses: async () => [...businesses].map((business_id) => ({ business_id, health_restrictions: world.health, name: 'Studio Bela', branches: [] })),
    },
  });
});
beforeEach(() => {
  Object.assign(world, { health: false, now: START });
  businesses.clear();
  staff.clear();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const call = (a: Appointment, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url: `/v1/consumer/appointments/${a.appointmentId}/review`,
    headers: { ...actorHeaders('consumer', a.consumerId), ...(method === 'POST' ? { 'idempotency-key': newId() } : {}) },
    ...(payload ? { payload } : {}),
  });

async function salon(): Promise<Appointment> {
  const a = appointment(await env.provision());
  businesses.add(a.businessId);
  return a;
}

const payment = (a: Appointment, paymentId: string, over: { event?: 'on_site_recorded' | 'voided'; method?: string } = {}): Envelope =>
  createEnvelope({
    event_type: `payments.payment.${over.event ?? 'on_site_recorded'}.v1`,
    tenant_id: a.tenantId,
    actor: { type: 'system', id: 'svc-payments' },
    correlation_id: newId(),
    data: { payment_id: paymentId, appointment_id: a.appointmentId, method: over.method ?? 'on_site_cash', amount_cents: 8000 },
  });

async function attended(s: Appointment, over: { origin?: string; paid?: boolean } = {}): Promise<Appointment> {
  const a = appointment(s.tenantId, { businessId: s.businessId, branchId: s.branchId, professionalId: s.professionalId, startAt: world.now });
  const done = completedEvent(a, world.now);
  await applySchedulingEvent(spaces, { ...done, data: { ...done.data, origin: over.origin ?? 'manual' } });
  if (over.paid ?? true) await applyPaymentEvent(spaces, payment(a, `pay_${newId()}`));
  return a;
}
const submit = async (a: Appointment, payload: Record<string, unknown> = { rating: 5 }): Promise<string> => {
  const res = await call(a, 'POST', payload);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().state;
};
async function submitMany(s: Appointment, count: number, over: { origin?: string; paid?: boolean } = {}): Promise<string[]> {
  const states: string[] = [];
  for (let i = 0; i < count; i += 1) states.push(await submit(await attended(s, over)));
  return states;
}

describe('equipe do negócio (REQ-AVA-040, SC-006)', () => {
  it('quem é da equipe não avalia o próprio negócio, e a tela sabe disso antes de abrir', async () => {
    const s = await salon();
    const a = await attended(s);
    staff.add(`${a.consumerId}:${a.tenantId}`);
    const seen = (await call(a, 'GET')).json();
    expectContract(MINE, 'get', seen);
    expect(seen).toMatchObject({ can_review: false, blocked_reason: 'review.staff_member', review: null });

    const res = await call(a, 'POST', { rating: 5 });
    expect([res.statusCode, res.json().code]).toEqual([403, 'review.staff_member']);
    expect(await spaces.tenant(a.tenantId).selectFrom('engagement_review').selectAll().execute()).toEqual([]);
  });

  it('a mesma pessoa avalia outro negócio normalmente', async () => {
    const [own, other] = [await salon(), await salon()];
    const a = await attended(other);
    staff.add(`${a.consumerId}:${own.tenantId}`);
    expect(await submit(a)).toBe('scheduled');
  });
});

describe('pico de avaliações (REQ-AVA-041)', () => {
  it('num dia com 10 avaliações de agendamentos manuais pagos no local, da 5ª em diante ficam retidas', async () => {
    const s = await salon();
    expect(await submitMany(s, 10)).toEqual([...Array<string>(4).fill('scheduled'), ...Array<string>(6).fill('held')]);

    const held = (await outboxOf(spaces, s.tenantId)).filter((e) => e.env.event_type === 'engagement.review.held.v1');
    expect(held).toHaveLength(6);
    expect(held[0]?.env.data).toMatchObject({ business_id: s.businessId, hold_reason: 'volume_spike' });

    // A Gestão é avisada na fila de moderação.
    const queue = await app.inject({
      method: 'GET',
      url: '/v1/admin/reviews/moderation',
      headers: { [GATEWAY_TOKEN_HEADER]: GW_TOKEN, [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 }), [ROLES_HEADER]: 'support' },
    });
    expect(queue.json().items.map((i: { reason: string }) => i.reason)).toEqual(Array(6).fill('volume_spike'));
  });

  it('o mesmo volume não retém agendamento feito pelo consumidor nem pago pela plataforma', async () => {
    const s = await salon();
    expect(await submitMany(s, 6, { origin: 'link' })).toEqual(Array(6).fill('scheduled'));
    expect(await submitMany(s, 6, { paid: false })).toEqual(Array(6).fill('scheduled'));
  });

  it('o volume normal do negócio não é pico: a média conta todas as avaliações dos últimos 90 dias', async () => {
    const s = await salon();
    const history = (daysAgo: number, submitted: number) => ({ business_id: ref, day: new Date(START.getTime() - daysAgo * DAY).toISOString().slice(0, 10), submitted, manual_on_site: 0 });
    const [first] = [await attended(s)];
    const { business_id: ref } = await spaces.tenant(s.tenantId).selectFrom('engagement_appointment_ref').select('business_id').executeTakeFirstOrThrow();
    // Média de 2 por dia; a de 91 dias atrás não conta.
    await spaces.tenant(s.tenantId).insertInto('engagement_review_volume').values([history(1, 100), history(90, 80), history(91, 5000)]).execute();
    expect(await submit(first as Appointment)).toBe('scheduled');
    expect(await submitMany(s, 6)).toEqual([...Array<string>(5).fill('scheduled'), 'held']);
  });

  it('no dia seguinte a conta recomeça', async () => {
    const s = await salon();
    expect((await submitMany(s, 5)).at(-1)).toBe('held');
    world.now = new Date(START.getTime() + DAY);
    expect(await submitMany(s, 4)).toEqual(Array(4).fill('scheduled'));
  });

  it('envios ao mesmo tempo não escapam da conta', async () => {
    const s = await salon();
    const all = await Promise.all(Array.from({ length: 10 }, () => attended(s)));
    const states = await Promise.all(all.map((a) => submit(a)));
    expect(states.filter((x) => x === 'held')).toHaveLength(6);
  });

  it('o mínimo ajustado na Gestão vale já no envio seguinte', async () => {
    const [current] = await spaces.global.selectFrom('engagement_moderation_terms').selectAll().orderBy('version', 'desc').limit(1).execute();
    await spaces.global.updateTable('engagement_moderation_terms').set({ spike_min: 2 }).where('version', '=', current!.version).execute();
    try {
      expect(await submitMany(await salon(), 2)).toEqual(['scheduled', 'held']);
    } finally {
      await spaces.global.updateTable('engagement_moderation_terms').set({ spike_min: current!.spike_min }).where('version', '=', current!.version).execute();
    }
  });

  it('corrigir o texto não libera a avaliação retida, e apagar não abre espaço para outra', async () => {
    const s = await salon();
    await submitMany(s, 4);
    const fifth = await attended(s);
    expect(await submit(fifth)).toBe('held');
    expect((await call(fifth, 'PATCH', { rating: 5, comment: 'Ótimo atendimento' })).json().state).toBe('held');
    expect((await call(fifth, 'DELETE')).statusCode).toBe(204);
    expect(await submitMany(s, 1)).toEqual(['held']);
  });
});

describe('pagamento no local', () => {
  const paidRows = (a: Appointment) => spaces.tenant(a.tenantId).selectFrom('engagement_on_site_payment').select(['payment_id', 'voided']).execute();

  it('assina só o registro no local e a anulação', () => {
    expect(paymentsTopology).toMatchObject({ exchange: 'payments.events', bindings: ['payments.payment.on_site_recorded.v1', 'payments.payment.voided.v1'] });
  });

  it('anulado deixa de contar, mesmo que a anulação chegue antes do registro', async () => {
    const s = await salon();
    const a = await attended(s, { paid: false });
    expect(await applyPaymentEvent(spaces, payment(a, 'pay_1', { event: 'voided' }))).toBe(true);
    expect(await applyPaymentEvent(spaces, payment(a, 'pay_1'))).toBe(true);
    expect((await paidRows(a)).map((r) => [r.payment_id, Boolean(r.voided)])).toEqual([['pay_1', true]]);
    await submitMany(s, 4);
    expect(await submit(a)).toBe('scheduled');
  });

  it('o mesmo evento repetido, o pago pela plataforma e a anulação sem agendamento não gravam nada', async () => {
    const a = await attended(await salon(), { paid: false });
    const once = payment(a, 'pay_2');
    expect([await applyPaymentEvent(spaces, once), await applyPaymentEvent(spaces, once)]).toEqual([true, false]);
    expect(await applyPaymentEvent(spaces, payment(a, 'pay_3', { event: 'voided', method: 'pix' }))).toBe(false);
    const orphan = payment(a, 'pay_4', { event: 'voided' });
    expect(await applyPaymentEvent(spaces, { ...orphan, data: { ...orphan.data, appointment_id: null } })).toBe(false);
    expect(await paidRows(a)).toHaveLength(1);
  });
});

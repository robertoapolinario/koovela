import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, appointment, appointmentEvent, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import type { EngagementPorts } from '../../clients/ports.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { engagementPlugin } from '../../plugin.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';

/** História 1 da spec 016 (T007/T008): só quem foi atendido avalia, uma vez, no prazo. MySQL real, do evento da agenda à rota. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const COMPLETED_AT = new Date('2026-11-28T14:00:00Z');

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;
let tenantId: string;

/** O que os outros domínios respondem, e o relógio. */
const world = { name: 'Ana Souza', preRegistered: false, health: false, enabled: true, now: COMPLETED_AT };
const businesses: string[] = [];
const ports: EngagementPorts = {
  consumer: async () => ({ name: world.name, pre_registered: world.preRegistered }),
  businesses: async () => businesses.map((business_id) => ({ business_id, health_restrictions: world.health })),
};

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  tenantId = await env.provision();
  app = Fastify();
  await app.register(engagementPlugin, { spaces, ports, gatewayToken: GW_TOKEN, enabled: () => world.enabled, now: () => world.now });
});
beforeEach(() => {
  Object.assign(world, { name: 'Ana Souza', preRegistered: false, health: false, enabled: true, now: new Date(COMPLETED_AT.getTime() + 3 * HOUR) });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

/** Atendimento conhecido do domínio, no estado pedido. */
async function attended(event = 'completed', state = 'CONCLUIDO'): Promise<Appointment> {
  const a = appointment(tenantId);
  businesses.push(a.businessId);
  await applySchedulingEvent(spaces, appointmentEvent(a, event, state, COMPLETED_AT));
  return a;
}
const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', a: Appointment, payload?: Record<string, unknown>, opts: { as?: string; key?: string } = {}) =>
  app.inject({
    method,
    url: `/v1/consumer/appointments/${a.appointmentId}/review`,
    headers: { ...actorHeaders('consumer', opts.as ?? a.consumerId), ...(method === 'POST' ? { 'idempotency-key': opts.key ?? newId() } : {}) },
    ...(payload ? { payload } : {}),
  });
const rowOf = (a: Appointment) => spaces.tenant(tenantId).selectFrom('engagement_review').selectAll().where('appointment_id', '=', uuidToBin(a.appointmentId)).executeTakeFirst();
const eventsOf = async (a: Appointment) => (await outboxOf(spaces, tenantId)).filter((e) => e.env.data.appointment_id === a.appointmentId);
const FULL = { rating: 4, tags: ['result', 'punctuality'], comment: ' Amei o corte! ', show_first_name: true };

describe('só quem foi atendido avalia (REQ-AVA-001)', () => {
  it('grava a avaliação do atendimento concluído, com publicação em 48 h', async () => {
    const a = await attended();
    const res = await call('POST', a, FULL);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ rating: 4, tags: ['result', 'punctuality'], comment: 'Amei o corte!', author_display: 'Ana S.', state: 'scheduled', edited: false });
    expect(res.json().publish_at).toBe(new Date(world.now.getTime() + 48 * HOUR).toISOString());
    const row = await rowOf(a);
    expect(row).toMatchObject({ service_month: '2026-11', branch_id: uuidToBin(a.branchId), professional_id: uuidToBin(a.professionalId), business_id: uuidToBin(a.businessId) });
  });

  it.each([
    ['confirmed', 'CONFIRMADO'],
    ['no_show', 'NO_SHOW'],
    ['cancelled_by_consumer', 'CANCELADO_USUARIO'],
    ['expired', 'EXPIRADO'],
    ['rescheduled', 'REAGENDADO'],
  ])('recusa o agendamento que ficou em %s', async (event, state) => {
    const a = await attended(event, state);
    const res = await call('POST', a, FULL);
    expect([res.statusCode, res.json().code]).toEqual([409, 'review.not_completed']);
    expect(await rowOf(a)).toBeUndefined();
  });

  it.each(['GET', 'POST', 'PATCH', 'DELETE'] as const)('%s de outra pessoa responde 404 e não muda nada', async (method) => {
    const a = await attended();
    await call('POST', a, FULL);
    const res = await call(method, a, method === 'GET' || method === 'DELETE' ? undefined : { rating: 1 }, { as: newId() });
    expect(res.statusCode).toBe(404);
    expect(await rowOf(a)).toMatchObject({ rating: 4, state: 'scheduled' });
  });

  it('atendimento desconhecido responde 404; sem credencial, 401; equipe, 403', async () => {
    expect((await call('POST', appointment(tenantId), FULL)).statusCode).toBe(404);
    const a = await attended();
    const url = `/v1/consumer/appointments/${a.appointmentId}/review`;
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url, headers: actorHeaders('staff', a.consumerId) })).statusCode).toBe(403);
  });

  it.each(['POST', 'PATCH', 'DELETE'] as const)('%s sem credencial responde 401; da equipe, 403; e nada muda', async (method) => {
    const a = await attended();
    await call('POST', a, FULL);
    const request = { method, url: `/v1/consumer/appointments/${a.appointmentId}/review`, ...(method === 'DELETE' ? {} : { payload: { rating: 1 } }) };
    expect((await app.inject({ ...request, headers: { 'idempotency-key': newId() } })).statusCode).toBe(401);
    expect((await app.inject({ ...request, headers: { ...actorHeaders('staff', a.consumerId), 'idempotency-key': newId() } })).statusCode).toBe(403);
    expect(await rowOf(a)).toMatchObject({ rating: 4, state: 'scheduled' });
  });

  it('pré-cadastro só avalia depois de confirmar o celular', async () => {
    const a = await attended();
    world.preRegistered = true;
    const res = await call('POST', a, FULL);
    expect([res.statusCode, res.json().code]).toEqual([403, 'review.otp_required']);
    world.preRegistered = false;
    expect((await call('POST', a, FULL)).statusCode).toBe(201);
  });
});

describe('uma avaliação por atendimento', () => {
  it('a segunda é recusada; a repetição da mesma chave devolve a primeira', async () => {
    const a = await attended();
    const first = await call('POST', a, FULL, { key: 'chave-1' });
    const again = await call('POST', a, FULL, { key: 'chave-1' });
    expect([again.statusCode, again.json().review_id]).toEqual([201, first.json().review_id]);
    const second = await call('POST', a, { rating: 1 }, { key: 'chave-2' });
    expect([second.statusCode, second.json().code]).toEqual([409, 'review.already_reviewed']);
    expect((await eventsOf(a)).map((e) => e.env.event_type)).toEqual(['engagement.review.submitted.v1']);
  });

  it('dois envios ao mesmo tempo gravam só um', async () => {
    const a = await attended();
    const results = await Promise.all([1, 2, 3, 4].map((rating) => call('POST', a, { rating })));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect(await eventsOf(a)).toHaveLength(1);
  });

  it('o prazo de 14 dias vale para enviar e para editar', async () => {
    const [late, inTime] = [await attended(), await attended()];
    world.now = new Date(COMPLETED_AT.getTime() + 14 * DAY - 1);
    expect((await call('POST', inTime, FULL)).statusCode).toBe(201);
    world.now = new Date(COMPLETED_AT.getTime() + 14 * DAY);
    const res = await call('POST', late, FULL);
    expect([res.statusCode, res.json().code]).toEqual([409, 'review.window_closed']);
    const edit = await call('PATCH', inTime, { rating: 1 });
    expect([edit.statusCode, edit.json().code]).toEqual([409, 'review.window_closed']);
    expect(await rowOf(inTime)).toMatchObject({ rating: 4 });
  });
});

describe('conteúdo da avaliação (REQ-AVA-003; D66)', () => {
  it.each([
    ['nota 0', { rating: 0 }],
    ['nota 6', { rating: 6 }],
    ['nota quebrada', { rating: 4.5 }],
    ['sem nota', { comment: 'oi' }],
    ['marcação desconhecida', { rating: 5, tags: ['price'] }],
    ['comentário de 1.001 caracteres', { rating: 5, comment: 'a'.repeat(1001) }],
    ['campo a mais', { rating: 5, author_display: 'Outra Pessoa' }],
  ])('recusa %s', async (_name, payload) => {
    const a = await attended();
    expect((await call('POST', a, payload)).statusCode).toBe(400);
    expect(await rowOf(a)).toBeUndefined();
  });

  it('aceita só a nota, e o comentário de 1.000 caracteres', async () => {
    const [bare, long] = [await attended(), await attended()];
    expect((await call('POST', bare, { rating: 5 })).json()).toMatchObject({ comment: null, tags: [] });
    expect((await call('POST', long, { rating: 5, comment: 'ã'.repeat(1000) })).json().comment).toHaveLength(1000);
  });

  it('com o nome desligado, o autor é "cliente Koovela" e o nome não é gravado', async () => {
    const a = await attended();
    await call('POST', a, { rating: 5, show_first_name: false });
    expect(await rowOf(a)).toMatchObject({ author_display: 'cliente Koovela' });
  });
});

describe('em saúde a avaliação nasce privada (REQ-AVA-011)', () => {
  it('sem data de publicação e sem "Preço justo"', async () => {
    const a = await attended();
    world.health = true;
    expect((await call('POST', a, { rating: 5, tags: ['fair_price'] })).statusCode).toBe(400);
    const res = await call('POST', a, { rating: 5, tags: ['result'] });
    expect(res.json()).toMatchObject({ state: 'private', publish_at: null });
    expect((await eventsOf(a))[0]?.env.data.visibility).toBe('private');
  });

  it('negócio que a consulta não encontra é tratado como saúde', async () => {
    const a = appointment(tenantId);
    await applySchedulingEvent(spaces, completedEvent(a, COMPLETED_AT));
    expect((await call('POST', a, { rating: 5 })).json()).toMatchObject({ state: 'private', publish_at: null });
  });
});

describe('editar e remover (REQ-AVA-004)', () => {
  it('a edição troca o conteúdo, marca "editada" e não adia a publicação', async () => {
    const a = await attended();
    const { publish_at } = (await call('POST', a, FULL)).json();
    world.now = new Date(world.now.getTime() + DAY);
    const res = await call('PATCH', a, { rating: 2, comment: 'Mudei de ideia', show_first_name: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rating: 2, tags: [], comment: 'Mudei de ideia', author_display: 'cliente Koovela', edited: true, publish_at });
    expect((await eventsOf(a)).map((e) => [e.env.event_type, e.env.data.low_rating])).toEqual([
      ['engagement.review.submitted.v1', false],
      ['engagement.review.edited.v1', true],
    ]);
  });

  it('a remoção vale em qualquer prazo, guarda o registro e não abre outra avaliação', async () => {
    const a = await attended();
    await call('POST', a, FULL, { key: 'mesma' });
    world.now = new Date(COMPLETED_AT.getTime() + 60 * DAY);
    expect((await call('DELETE', a)).statusCode).toBe(204);
    expect(await rowOf(a)).toMatchObject({ state: 'removed', removed_by: 'consumer', removed_at: world.now });
    expect((await call('DELETE', a)).statusCode).toBe(404);
    expect((await call('PATCH', a, { rating: 5 })).statusCode).toBe(404);
    world.now = new Date(COMPLETED_AT.getTime() + DAY);
    expect((await call('POST', a, FULL, { key: 'mesma' })).json().code).toBe('review.already_reviewed');
    expect((await eventsOf(a)).at(-1)?.env.event_type).toBe('engagement.review.removed.v1');
  });

  it('sem avaliação, editar e remover respondem 404', async () => {
    const a = await attended();
    expect((await call('PATCH', a, { rating: 5 })).statusCode).toBe(404);
    expect((await call('DELETE', a)).statusCode).toBe(404);
  });
});

describe('o que a tela lê antes de abrir', () => {
  it('diz se dá para avaliar, até quando, quem vê e como o nome aparece', async () => {
    const a = await attended();
    expect((await call('GET', a)).json()).toEqual({
      can_review: true,
      can_edit: false,
      blocked_reason: null,
      closes_at: new Date(COMPLETED_AT.getTime() + 14 * DAY).toISOString(),
      visibility: 'public',
      available_tags: ['result', 'punctuality', 'service', 'ambience', 'hygiene', 'fair_price'],
      author_preview: 'Ana S.',
      review: null,
    });
    await call('POST', a, FULL);
    expect((await call('GET', a)).json()).toMatchObject({ can_review: false, can_edit: true, blocked_reason: 'review.already_reviewed', review: { rating: 4, comment: 'Amei o corte!' } });
    await call('DELETE', a);
    expect((await call('GET', a)).json()).toMatchObject({ can_review: false, can_edit: false, review: null });
  });

  it('o evento atrasado da agenda não reabre um atendimento já concluído', async () => {
    const a = await attended();
    await applySchedulingEvent(spaces, appointmentEvent(a, 'checked_in', 'EM_ATENDIMENTO', new Date(COMPLETED_AT.getTime() - HOUR)));
    expect((await call('GET', a)).json().can_review).toBe(true);
  });
});

it('com a função desligada, a rota não existe para ninguém', async () => {
  const a = await attended();
  world.enabled = false;
  for (const method of ['GET', 'POST', 'PATCH', 'DELETE'] as const) {
    const res = await call(method, a, method === 'POST' || method === 'PATCH' ? FULL : undefined);
    expect([method, res.statusCode]).toEqual([method, 404]);
  }
  expect(await rowOf(a)).toBeUndefined();
});

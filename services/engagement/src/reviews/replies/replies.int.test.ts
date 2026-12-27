import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { expectContract } from '../../__tests__/contract.ts';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import type { EngagementPorts, StorefrontPort } from '../../clients/ports.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { engagementPlugin } from '../../plugin.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { publishReviewsJob } from '../publish/publish.ts';

/** História 3 da spec 016 (T021 e T022): a equipe acompanha e responde. MySQL real, da rota à rota. */
const HOUR = 3_600_000;
const START = new Date('2026-11-28T14:00:00Z');
const LIST = '/v1/tenant/reviews';
const REPLY = '/v1/tenant/reviews/{review_id}/reply';
const SETTINGS = '/v1/tenant/reviews/settings';

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;

const world = { health: false, enabled: true, now: START };
const businesses = new Set<string>();
/** Conta da equipe → colaborador que ela é na 007. */
const professionals = new Map<string, string>();
const ports: EngagementPorts = {
  consumer: async () => ({ name: 'Ana Souza', pre_registered: false }),
  businesses: async () => [...businesses].map((business_id) => ({ business_id, health_restrictions: world.health })),
};
const storefront: StorefrontPort = { visibleBusinesses: async () => (world.health ? [] : [...businesses].map((business_id) => ({ business_id, slug: `s-${business_id}` }))) };
const team = {
  ownProfessionalId: async (_tenant: string, headers: Readonly<Record<string, string | string[] | undefined>>) => {
    const actor = JSON.parse(Buffer.from(String(headers[ACTOR_HEADER]), 'base64url').toString('utf8')) as { subject_id: string };
    return professionals.get(actor.subject_id) ?? null;
  },
};

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, { spaces, ports, storefront, team, gatewayToken: GW_TOKEN, enabled: () => world.enabled, now: () => world.now });
});
beforeEach(() => {
  Object.assign(world, { health: false, enabled: true, now: START });
  businesses.clear();
  professionals.clear();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const after = (ms: number) => void (world.now = new Date(world.now.getTime() + ms));
const publish = async () => {
  after(48 * HOUR);
  await publishReviewsJob({ spaces: () => spaces, now: () => world.now }).run(spaces.global);
};

interface Person {
  readonly tenantId: string;
  readonly accountId: string;
  readonly headers: Record<string, string>;
}
function member(tenantId: string, roles: string, over: { branches?: string[]; professionalId?: string; kind?: 'staff' | 'support' } = {}): Person {
  const accountId = newId();
  if (over.professionalId) professionals.set(accountId, over.professionalId);
  return {
    tenantId,
    accountId,
    headers: {
      [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
      [ACTOR_HEADER]: encodeActor({ kind: over.kind ?? 'staff', subject_id: accountId, session_id: newId(), tenant_id: tenantId, auth_time: 0 }),
      [TENANT_HEADER]: tenantId,
      [ROLES_HEADER]: roles,
      ...(over.branches ? { [BRANCH_SCOPE_HEADER]: over.branches.join(',') } : {}),
    },
  };
}

interface Salon {
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly professionalId: string;
  readonly owner: Person;
}
async function salon(): Promise<Salon> {
  const a = appointment(await env.provision());
  businesses.add(a.businessId);
  return { tenantId: a.tenantId, businessId: a.businessId, branchId: a.branchId, professionalId: a.professionalId, owner: member(a.tenantId, 'owner') };
}

const mine = (a: Appointment, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url: `/v1/consumer/appointments/${a.appointmentId}/review`,
    headers: { ...actorHeaders('consumer', a.consumerId), ...(method === 'POST' ? { 'idempotency-key': newId() } : {}) },
    ...(payload ? { payload } : {}),
  });
type Reviewed = Appointment & { readonly reviewId: string };
async function review(s: Salon, payload: Record<string, unknown>, over: Partial<Appointment> = {}): Promise<Reviewed> {
  const a = appointment(s.tenantId, { businessId: s.businessId, branchId: s.branchId, professionalId: s.professionalId, startAt: world.now, ...over });
  await applySchedulingEvent(spaces, completedEvent(a, world.now));
  const res = await mine(a, 'POST', payload);
  expect(res.statusCode).toBe(201);
  return { ...a, reviewId: res.json().review_id };
}

async function list(p: Person, query = '') {
  const res = await app.inject({ method: 'GET', url: `${LIST}${query}`, headers: p.headers });
  expect(res.statusCode, res.body).toBe(200);
  expectContract(LIST, 'get', res.json());
  return res.json();
}
const ids = async (p: Person, query = ''): Promise<string[]> => (await list(p, query)).items.map((r: { review_id: string }) => r.review_id);
const reply = (p: Person, reviewId: string, body: unknown = 'Obrigada pela visita!') => app.inject({ method: 'PUT', url: `${LIST}/${reviewId}/reply`, headers: p.headers, payload: { body } as object });
const visit = async (s: Salon) => (await app.inject({ method: 'GET', url: `/v1/public/s-${s.businessId}/reviews`, headers: { [GATEWAY_TOKEN_HEADER]: GW_TOKEN, [TENANT_HEADER]: s.tenantId } })).json();
const posted = async (s: Salon) => (await outboxOf(spaces, s.tenantId)).filter((e) => e.env.event_type === 'engagement.review_reply.posted.v1');

describe('resposta única, editável por 24 h (REQ-AVA-020 e 021)', () => {
  it('responde, corrige no prazo sem avisar de novo, e depois de 24 h é recusada', async () => {
    const s = await salon();
    const r = await review(s, { rating: 2, comment: 'Atrasou' });
    const first = await reply(s.owner, r.reviewId, '  Desculpe o atraso.  ');
    expect(first.statusCode, first.body).toBe(200);
    expectContract(REPLY, 'put', first.json());
    expect(first.json()).toMatchObject({ body: 'Desculpe o atraso.', author_role: 'owner', editable_until: new Date(START.getTime() + 24 * HOUR).toISOString() });

    after(24 * HOUR - 1);
    expect((await list(s.owner)).items[0].can_reply).toBe(true);
    const fixed = await reply(s.owner, r.reviewId, 'Desculpe a espera.');
    // Corrigir não estica o prazo.
    expect(fixed.json()).toMatchObject({ body: 'Desculpe a espera.', editable_until: first.json().editable_until });
    after(1);
    const late = await reply(s.owner, r.reviewId, 'Tarde demais');
    expect([late.statusCode, late.json().code]).toEqual([409, 'review.reply_locked']);
    const [item] = (await list(s.owner)).items;
    expect(item).toMatchObject({ can_reply: false, reply: { body: 'Desculpe a espera.' } });

    const events = await posted(s);
    expect(events.map((e) => e.env.data)).toEqual([{ review_id: r.reviewId, appointment_id: r.appointmentId, consumer_id: r.consumerId }]);
    expect(JSON.stringify(events)).not.toMatch(/Desculpe|Atrasou/);
  });

  it('duas respostas ao mesmo tempo viram uma só, com um aviso só', async () => {
    const s = await salon();
    const r = await review(s, { rating: 5 });
    const results = await Promise.all([reply(s.owner, r.reviewId, 'A'), reply(s.owner, r.reviewId, 'B')]);
    expect(results.map((x) => x.statusCode)).toEqual([200, 200]);
    expect(await posted(s)).toHaveLength(1);
  });

  it('vazia ou com mais de 1.000 caracteres é recusada', async () => {
    const s = await salon();
    const r = await review(s, { rating: 5 });
    for (const body of ['', '   ', 'x'.repeat(1001), null]) expect((await reply(s.owner, r.reviewId, body)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await reply(s.owner, r.reviewId, 'é'.repeat(1000))).statusCode).toBe(200);
  });

  it('a removida pelo autor some da lista e não pode ser respondida', async () => {
    const s = await salon();
    const r = await review(s, { rating: 1 });
    expect((await mine(r, 'DELETE')).statusCode).toBe(204);
    expect(await ids(s.owner)).toEqual([]);
    expect((await reply(s.owner, r.reviewId)).statusCode).toBe(404);
  });
});

describe('quem vê e quem responde (Permissões)', () => {
  it('cada perfil alcança só o seu: rede, filial ou os próprios atendimentos', async () => {
    const s = await salon();
    const other = { branchId: newId(), professionalId: newId() };
    const here = await review(s, { rating: 5 });
    const there = await review(s, { rating: 4 }, other);
    const manager = member(s.tenantId, 'manager', { branches: [s.branchId] });
    const reception = member(s.tenantId, 'receptionist', { branches: [s.branchId] });
    const pro = member(s.tenantId, 'professional', { professionalId: s.professionalId });
    const stranger = member(s.tenantId, 'professional');
    const support = member(s.tenantId, 'support', { kind: 'support' });
    const noBranch = member(s.tenantId, 'manager', { branches: [] });

    expect(await ids(s.owner)).toEqual([there.reviewId, here.reviewId]);
    expect(await ids(support)).toEqual([there.reviewId, here.reviewId]);
    for (const p of [manager, reception, pro]) expect(await ids(p)).toEqual([here.reviewId]);
    for (const p of [stranger, noBranch]) expect(await list(p)).toMatchObject({ items: [], unanswered_count: 0, professionals: [] });
    // O filtro nunca abre o alcance.
    expect(await ids(pro, `?professional_id=${other.professionalId}`)).toEqual([]);
    expect(await ids(manager, `?branch_id=${other.branchId}`)).toEqual([]);

    for (const p of [manager, pro, stranger, noBranch]) expect((await reply(p, there.reviewId)).statusCode).toBe(404);
    for (const p of [reception, support]) {
      expect((await reply(p, here.reviewId)).statusCode).toBe(403);
      expect((await list(p)).items.every((i: { can_reply: boolean }) => !i.can_reply)).toBe(true);
    }
    expect((await reply(pro, here.reviewId)).json()).toMatchObject({ author_role: 'professional' });
    expect((await reply(manager, here.reviewId)).json()).toMatchObject({ author_role: 'branch_manager' });
  });

  it('quem gerencia uma filial e atende em outra alcança as duas', async () => {
    const s = await salon();
    const elsewhere = await review(s, { rating: 5 }, { branchId: newId() });
    const third = await review(s, { rating: 5 }, { branchId: newId(), professionalId: newId() });
    const both = member(s.tenantId, 'manager,professional', { branches: [s.branchId], professionalId: s.professionalId });
    expect(await ids(both)).toEqual([elsewhere.reviewId]);
    expect((await reply(both, elsewhere.reviewId)).json()).toMatchObject({ author_role: 'professional' });
    expect((await reply(both, third.reviewId)).statusCode).toBe(404);
  });

  it('outro negócio não vê nem responde, e consumidor ou pedido sem credencial é recusado', async () => {
    const [a, b] = [await salon(), await salon()];
    const r = await review(a, { rating: 5 });
    expect(await ids(b.owner)).toEqual([]);
    expect((await reply(b.owner, r.reviewId)).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: LIST })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: LIST, headers: { ...actorHeaders('consumer', newId()), [TENANT_HEADER]: a.tenantId } })).statusCode).toBe(403);
  });

  it('a equipe não tem como editar nem remover a avaliação (REQ-AVA-022)', async () => {
    const s = await salon();
    const r = await review(s, { rating: 1, comment: 'Ruim' });
    for (const method of ['PATCH', 'PUT', 'DELETE', 'POST'] as const) {
      expect((await app.inject({ method, url: `${LIST}/${r.reviewId}`, headers: s.owner.headers, ...(method === 'DELETE' ? {} : { payload: { rating: 5 } }) })).statusCode).toBe(404);
      const asAuthor = await app.inject({ method, url: `/v1/consumer/appointments/${r.appointmentId}/review`, headers: { ...s.owner.headers, 'idempotency-key': newId() }, ...(method === 'DELETE' ? {} : { payload: { rating: 5 } }) });
      expect([403, 404]).toContain(asAuthor.statusCode);
    }
    await reply(s.owner, r.reviewId);
    expect((await list(s.owner)).items[0]).toMatchObject({ rating: 1, comment: 'Ruim' });
  });

  it('com a flag desligada, nada responde', async () => {
    const s = await salon();
    const r = await review(s, { rating: 5 });
    world.enabled = false;
    expect((await reply(s.owner, r.reviewId)).statusCode).toBe(404);
    for (const url of [LIST, SETTINGS]) expect((await app.inject({ method: 'GET', url, headers: s.owner.headers })).statusCode).toBe(404);
  });
});

describe('o que a equipe acompanha (P24, história 3 cenário 1)', () => {
  it('filtra por filial, profissional, nota, resposta e período', async () => {
    const s = await salon();
    const other = { branchId: newId(), professionalId: newId() };
    const [five, two, far] = [await review(s, { rating: 5 }), await review(s, { rating: 2 }), await review(s, { rating: 3 }, other)];
    await reply(s.owner, five.reviewId);
    expect(await ids(s.owner, `?branch_id=${other.branchId}`)).toEqual([far.reviewId]);
    expect(await ids(s.owner, `?professional_id=${s.professionalId}`)).toEqual([two.reviewId, five.reviewId]);
    expect(await ids(s.owner, '?rating_lte=3')).toEqual([far.reviewId, two.reviewId]);
    expect(await ids(s.owner, '?unanswered=true')).toEqual([far.reviewId, two.reviewId]);
    expect(await ids(s.owner, '?unanswered=false')).toEqual([five.reviewId]);
    expect((await list(s.owner)).unanswered_count).toBe(2);
    expect((await list(s.owner, `?branch_id=${s.branchId}`)).unanswered_count).toBe(1);

    const old = new Date('2026-10-10T12:00:00Z');
    await spaces.tenant(s.tenantId).updateTable('engagement_review').set({ created_at: old }).where('review_id', '=', uuidToBin(two.reviewId)).execute();
    expect(await ids(s.owner, `?from=${old.toISOString()}&to=2026-11-01T00:00:00Z`)).toEqual([two.reviewId]);
    expect(await ids(s.owner, `?to=${old.toISOString()}`)).toEqual([]);
    for (const bad of ['?rating_lte=6', '?branch_id=x', '?cursor=x', '?from=ontem', '?extra=1']) {
      expect((await app.inject({ method: 'GET', url: `${LIST}${bad}`, headers: s.owner.headers })).statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it('média e distribuição dos últimos 12 meses, e a nota de cada profissional', async () => {
    const s = await salon();
    const pro2 = newId();
    for (const rating of [5, 5, 4, 2]) await review(s, { rating });
    await publish();
    // Com 4, ainda não há média (REQ-AVA-013); a que não foi publicada não conta.
    await review(s, { rating: 1 }, { professionalId: pro2 });
    expect((await list(s.owner)).summary).toMatchObject({ average: null, count_12m: 4 });
    await publish();
    const page = await list(s.owner);
    expect(page.summary).toEqual({
      average: 3.4,
      count_12m: 5,
      distribution: [{ rating: 5, count: 2 }, { rating: 4, count: 1 }, { rating: 3, count: 0 }, { rating: 2, count: 1 }, { rating: 1, count: 1 }],
    });
    expect(page.professionals).toEqual([
      { professional_id: s.professionalId, average: null, count_12m: 4 },
      { professional_id: pro2, average: null, count_12m: 1 },
    ]);
    expect((await list(s.owner, `?professional_id=${pro2}`)).summary).toMatchObject({ count_12m: 1 });
    after(366 * 24 * HOUR);
    expect((await list(s.owner)).summary).toMatchObject({ average: null, count_12m: 0 });
  });

  it('em saúde, a equipe vê e responde, conta na média interna e nada vai a público', async () => {
    const s = await salon();
    world.health = true;
    const made: Reviewed[] = [];
    for (let i = 0; i < 5; i += 1) made.push(await review(s, { rating: 4, comment: 'Boa consulta' }));
    const last = made.at(-1)!;
    await reply(s.owner, last.reviewId, 'Agradecemos.');
    const page = await list(s.owner);
    expect(page.items[0]).toMatchObject({ state: 'private', publish_at: null, reply: { body: 'Agradecemos.' } });
    expect(page.summary).toMatchObject({ average: 4, count_12m: 5 });
    await publish();
    expect((await visit(s)).items).toEqual([]);
    // O autor lê a resposta na própria avaliação.
    expect((await mine(last, 'GET')).json().reply).toEqual({ body: 'Agradecemos.' });
  });

  it('página a página, sem repetir nem pular', async () => {
    const s = await salon();
    const all: string[] = [];
    for (let i = 0; i < 23; i += 1) all.unshift((await review(s, { rating: 5 })).reviewId);
    const first = await list(s.owner);
    const second = await list(s.owner, `?cursor=${first.next_cursor}`);
    expect([...first.items, ...second.items].map((r) => r.review_id)).toEqual(all);
    expect([first.items.length, second.next_cursor]).toEqual([20, null]);
  });
});

describe('o que o público vê (história 2 cenário 5 e casos de borda)', () => {
  it('a resposta aparece sem quem a escreveu, e "editada" só quando a avaliação muda depois dela', async () => {
    const s = await salon();
    const r = await review(s, { rating: 5, comment: 'Amei' });
    after(HOUR);
    expect((await mine(r, 'PATCH', { rating: 4, comment: 'Gostei' })).statusCode).toBe(200);
    await publish();
    const unanswered = (await visit(s)).items[0];
    expect(unanswered.comment).toBe('Gostei');
    expect(unanswered).not.toHaveProperty('edited');
    expect(unanswered).not.toHaveProperty('reply');
    await reply(s.owner, r.reviewId, 'Volte sempre!');
    const before = await visit(s);
    expect(before.items[0]).toMatchObject({ edited: false, reply: { body: 'Volte sempre!' } });
    expect(JSON.stringify(before)).not.toMatch(new RegExp(`${s.owner.accountId}|owner`));
    after(HOUR);
    await mine(r, 'PATCH', { rating: 3, comment: 'Pensando bem…' });
    // A resposta continua, e corrigi-la não tira a marca.
    await reply(s.owner, r.reviewId, 'Volte sempre, Ana!');
    expect((await visit(s)).items[0]).toMatchObject({ comment: 'Pensando bem…', edited: true, reply: { body: 'Volte sempre, Ana!' } });
    expect((await list(s.owner)).items[0]).toMatchObject({ edited: true });
  });
});

describe('"Mostrar avaliações na página" (REQ-AVA-010)', () => {
  const settings = (p: Person, payload?: object) => app.inject({ method: payload ? 'PUT' : 'GET', url: SETTINGS, headers: p.headers, ...(payload ? { payload } : {}) });

  it('o Proprietário desliga e as avaliações somem na hora; a equipe continua vendo', async () => {
    const s = await salon();
    await review(s, { rating: 5, comment: 'Amei' });
    await publish();
    const before = await settings(s.owner);
    expectContract(SETTINGS, 'get', before.json());
    expect(before.json().items).toEqual([{ business_id: s.businessId, show_reviews_on_page: true, always_private: false }]);
    expect((await visit(s)).items).toHaveLength(1);
    const off = await settings(s.owner, { business_id: s.businessId, show_reviews_on_page: false });
    expectContract(SETTINGS, 'put', off.json());
    expect((await settings(s.owner)).json().items[0].show_reviews_on_page).toBe(false);
    expect((await visit(s)).items).toEqual([]);
    expect((await list(s.owner)).items).toHaveLength(1);
    await settings(s.owner, { business_id: s.businessId, show_reviews_on_page: true });
    expect((await visit(s)).items).toHaveLength(1);
  });

  it('só o Proprietário, só do próprio negócio, e em saúde não se aplica', async () => {
    const s = await salon();
    const on = { business_id: s.businessId, show_reviews_on_page: true };
    for (const role of ['manager', 'receptionist', 'professional', 'support']) {
      expect((await settings(member(s.tenantId, role))).statusCode).toBe(403);
      expect((await settings(member(s.tenantId, role), on)).statusCode).toBe(403);
    }
    expect((await settings(s.owner, { ...on, business_id: newId() })).statusCode).toBe(404);
    world.health = true;
    expect((await settings(s.owner, on)).json()).toEqual({ business_id: s.businessId, show_reviews_on_page: false, always_private: true });
  });
});

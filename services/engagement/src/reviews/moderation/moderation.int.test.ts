import Fastify, { type FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { readAuditOutbox } from '@koovela/platform-audit';
import { expectContract } from '../../__tests__/contract.ts';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { TEST_TERMS } from '../../__tests__/moderation-terms.ts';
import { INITIAL_MODERATION_TERMS } from '../screening/initial-terms.ts';
import type { EngagementPorts, StorefrontPort } from '../../clients/ports.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { engagementPlugin } from '../../plugin.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { publishReviewsJob } from '../publish/publish.ts';
import { decisionDue, moderationQueueJob } from './queue.ts';

/** História 4 da spec 016 (T026 a T031): triagem, denúncia e decisão. MySQL real, da rota à rota. */
const HOUR = 3_600_000;
const START = new Date('2026-11-27T14:00:00Z');
const LIST = '/v1/tenant/reviews';
const MINE = '/v1/consumer/appointments/{appointment_id}/review';
const QUEUE = '/v1/admin/reviews/moderation';
const TERMS = '/v1/admin/reviews/terms';

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;

const world = { health: false, enabled: true, now: START };
const businesses = new Set<string>();
const professionals = new Map<string, string>();
const ports: EngagementPorts = {
  consumer: async () => ({ name: 'Ana Souza', pre_registered: false }),
  businesses: async () => [...businesses].map((business_id) => ({ business_id, health_restrictions: world.health, name: 'Studio Bela', branches: [] })),
};
const storefront: StorefrontPort = { visibleBusinesses: async () => [...businesses].map((business_id) => ({ business_id, slug: `s-${business_id}` })) };
const team = {
  ownProfessionalId: async (_tenant: string, headers: Readonly<Record<string, string | string[] | undefined>>) => {
    const actor = JSON.parse(Buffer.from(String(headers[ACTOR_HEADER]), 'base64url').toString('utf8')) as { subject_id: string };
    return professionals.get(actor.subject_id) ?? null;
  },
};

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  // A lista inicial (R6) já vem preenchida; estes termos menores valem só nos testes abaixo.
  expect(await spaces.global.selectFrom('engagement_moderation_terms').selectAll().execute()).toMatchObject([{ version: 1, ...INITIAL_MODERATION_TERMS }]);
  await spaces.global.updateTable('engagement_moderation_terms').set({ offensive: JSON.stringify(TEST_TERMS.offensive), health: JSON.stringify(TEST_TERMS.health) }).execute();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces, ports, storefront, team, gatewayToken: GW_TOKEN, enabled: () => world.enabled, now: () => world.now,
    names: { professionalName: async () => 'Bia Lopes' },
  });
});
beforeEach(async () => {
  Object.assign(world, { health: false, enabled: true, now: START });
  businesses.clear();
  professionals.clear();
  await spaces.global.deleteFrom('engagement_moderation_queue').execute();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const after = (ms: number) => void (world.now = new Date(world.now.getTime() + ms));
const runPublish = () => publishReviewsJob({ spaces: () => spaces, now: () => world.now }).run(spaces.global);
const publish = async () => {
  after(48 * HOUR);
  await runPublish();
};

type Headers = Record<string, string>;
function member(tenantId: string, roles: string, over: { branches?: string[]; professionalId?: string } = {}): Headers {
  const accountId = newId();
  if (over.professionalId) professionals.set(accountId, over.professionalId);
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: accountId, session_id: newId(), tenant_id: tenantId, auth_time: 0 }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: roles,
    ...(over.branches ? { [BRANCH_SCOPE_HEADER]: over.branches.join(',') } : {}),
  };
}
const admin = (role: string): Headers => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 }),
  [ROLES_HEADER]: role,
});
const support = admin('support');

interface Salon {
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly professionalId: string;
  readonly owner: Headers;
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
async function context(a: Appointment) {
  const body = (await mine(a, 'GET')).json();
  expectContract(MINE, 'get', body);
  return body;
}
type Reviewed = Appointment & { readonly reviewId: string };
async function review(s: Salon, payload: Record<string, unknown>): Promise<Reviewed> {
  const a = appointment(s.tenantId, { businessId: s.businessId, branchId: s.branchId, professionalId: s.professionalId, startAt: world.now });
  await applySchedulingEvent(spaces, completedEvent(a, world.now));
  const res = await mine(a, 'POST', payload);
  expect(res.statusCode, res.body).toBe(201);
  return { ...a, reviewId: res.json().review_id };
}

const visit = async (s: Salon) => (await app.inject({ method: 'GET', url: `/v1/public/s-${s.businessId}/reviews`, headers: { [GATEWAY_TOKEN_HEADER]: GW_TOKEN, [TENANT_HEADER]: s.tenantId } })).json();
const shownOnPage = async (s: Salon): Promise<string[]> => (await visit(s)).items.map((r: { review_id: string }) => r.review_id);
async function teamList(p: Headers) {
  const body = (await app.inject({ method: 'GET', url: LIST, headers: p })).json();
  expectContract(LIST, 'get', body);
  return body.items;
}
const report = (p: Headers, reviewId: string, payload: object = { reason: 'unrelated' }) => app.inject({ method: 'POST', url: `${LIST}/${reviewId}/report`, headers: p, payload });
async function queue(query = '') {
  const res = await app.inject({ method: 'GET', url: `${QUEUE}${query}`, headers: support });
  expect(res.statusCode, res.body).toBe(200);
  expectContract(QUEUE, 'get', res.json());
  return res.json();
}
const decide = (reviewId: string, decision: string, reason = 'O texto segue os critérios.', headers = support) =>
  app.inject({ method: 'POST', url: `/v1/admin/reviews/${reviewId}/decision`, headers, payload: { decision, reason } });
const events = async (s: Salon, type: string) => (await outboxOf(spaces, s.tenantId)).filter((e) => e.env.event_type === type).map((e) => e.env.data as Record<string, unknown>);
/** Soma e quantidade guardadas para o negócio: a média publicada só aparece com 5 avaliações. */
const counted = async (s: Salon) => (await visit(s)).summary.count_12m as number;

describe('triagem no envio (REQ-AVA-031)', () => {
  it('retém o texto com dado pessoal, conta o motivo ao autor e não mostra a ninguém, nem depois das 48 h', async () => {
    const s = await salon();
    const a = await review(s, { rating: 2, comment: 'Liguem para ela no (11) 98765-4321' });
    const seen = await context(a);
    expect(seen).toMatchObject({ review: { state: 'held' }, can_edit: true, moderation: { status: 'held', reason: 'personal_data' } });

    await publish();
    expect(await shownOnPage(s)).toEqual([]);
    expect(await teamList(s.owner)).toEqual([]);
    expect((await report(s.owner, a.reviewId)).statusCode).toBe(404);
    expect(await events(s, 'engagement.review.held.v1')).toMatchObject([{ review_id: a.reviewId, hold_reason: 'personal_data' }]);
    // Sem anúncio, a equipe não recebe o aviso de nota baixa por um texto que ainda não passou.
    expect(await events(s, 'engagement.review.submitted.v1')).toEqual([]);
    expect(JSON.stringify(await outboxOf(spaces, s.tenantId))).not.toContain('98765');
  });

  it('nota baixa e crítica dura passam sem retenção', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Péssimo. Não recomendo a ninguém.' });
    expect((await queue()).items).toEqual([]);
    await publish();
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
  });

  it('termo de saúde retém fora da saúde; em saúde a avaliação fica privada, sem fila (D66)', async () => {
    const s = await salon();
    await review(s, { rating: 4, comment: 'Pediram meu laudo na recepção' });
    expect((await queue()).items).toMatchObject([{ reason: 'health_terms' }]);

    world.health = true;
    const h = await review(s, { rating: 4, comment: 'Meu diagnóstico saiu no mesmo dia' });
    expect(await context(h)).toMatchObject({ review: { state: 'private' } });
    expect((await queue()).counts.held).toBe(1);
  });

  it('o autor tira o trecho, e a avaliação segue o caminho normal, com as 48 h do envio', async () => {
    const s = await salon();
    const a = await review(s, { rating: 5, comment: 'Ela atende no bia@example.com' });
    const edited = await mine(a, 'PATCH', { rating: 5, comment: 'Adorei' });
    expect(edited.json()).toMatchObject({ state: 'scheduled' });
    expect((await queue()).items).toEqual([]);
    expect(await events(s, 'engagement.review.submitted.v1')).toHaveLength(1);
    await publish();
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
  });

  it('editar uma publicada com ofensa tira da página e da média; mudar só a nota não refaz a triagem', async () => {
    const s = await salon();
    const a = await review(s, { rating: 5, comment: 'Muito bom' });
    await publish();
    expect(await counted(s)).toBe(1);
    expect((await mine(a, 'PATCH', { rating: 1, comment: 'O dono é um idiota' })).json()).toMatchObject({ state: 'held' });
    expect(await shownOnPage(s)).toEqual([]);
    expect(await counted(s)).toBe(0);

    expect((await decide(a.reviewId, 'publish')).statusCode).toBe(204);
    expect((await mine(a, 'PATCH', { rating: 2, comment: 'O dono é um idiota' })).json()).toMatchObject({ state: 'scheduled' });
    await runPublish();
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
    expect(await counted(s)).toBe(1);
  });
});

describe('denúncia do estabelecimento (REQ-AVA-032)', () => {
  it('exige um motivo da lista, deixa a avaliação visível e abre o prazo de 3 dias úteis', async () => {
    const s = await salon();
    const a = await review(s, { rating: 2, comment: 'Demorou muito' });
    expect((await report(s.owner, a.reviewId)).json()).toMatchObject({ code: 'review.not_published' });
    await publish();
    for (const bad of [{}, { reason: 'low_rating' }, { reason: 'spam', note: 'x'.repeat(501) }]) expect((await report(s.owner, a.reviewId, bad)).statusCode).toBe(400);
    expect((await teamList(s.owner))[0]).toMatchObject({ can_report: true });

    // Domingo, 29/11: conta de segunda a quarta.
    const res = await report(s.owner, a.reviewId, { reason: 'conflict_of_interest', note: 'É dona do salão ao lado' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ reason: 'conflict_of_interest', state: 'open', due_at: '2026-12-02T14:00:00.000Z', decision_note: null });
    expect(await shownOnPage(s)).toEqual([a.reviewId]);

    const [item] = await teamList(s.owner);
    expect(item.report).toMatchObject({ state: 'open' });
    expect(item).not.toHaveProperty('can_report');
    expect((await report(s.owner, a.reviewId)).json()).toMatchObject({ code: 'review.already_reported' });
    const opened = await events(s, 'engagement.review_report.opened.v1');
    expect(opened).toHaveLength(1);
    expect(JSON.stringify(opened)).not.toContain('dona do salão');
  });

  it('denunciam o Proprietário, o Gerente da filial e quem atendeu; a Recepção e os de fora, não', async () => {
    const s = await salon();
    const outsider = await salon();
    const a = await review(s, { rating: 2, comment: 'Demorou' });
    await publish();
    expect((await report(member(s.tenantId, 'receptionist', { branches: [s.branchId] }), a.reviewId)).statusCode).toBe(403);
    expect((await report(member(s.tenantId, 'manager', { branches: [newId()] }), a.reviewId)).statusCode).toBe(404);
    expect((await report(member(s.tenantId, 'professional', { professionalId: newId() }), a.reviewId)).statusCode).toBe(404);
    expect((await report(outsider.owner, a.reviewId)).statusCode).toBe(404);
    for (const p of [member(s.tenantId, 'professional', { professionalId: s.professionalId }), member(s.tenantId, 'manager', { branches: [s.branchId] })]) {
      expect((await report(p, a.reviewId)).statusCode).toBe(201);
      await decide(a.reviewId, 'keep');
    }
  });

  it('o autor remove a avaliação denunciada: a denúncia fecha e sai da fila', async () => {
    const s = await salon();
    const a = await review(s, { rating: 2, comment: 'Demorou' });
    await publish();
    await report(s.owner, a.reviewId);
    expect((await mine(a, 'DELETE')).statusCode).toBe(204);
    expect((await queue()).counts).toEqual({ held: 0, reported: 0 });
    expect((await decide(a.reviewId, 'remove')).statusCode).toBe(404);
  });
});

describe('fila e decisão da Gestão (REQ-AVA-033)', () => {
  it('mostra retidas e denunciadas pelo prazo, sem os dados pessoais, e filtra por tipo', async () => {
    const s = await salon();
    const published = await review(s, { rating: 2, comment: 'Nem fui atendida' });
    await publish();
    await report(s.owner, published.reviewId, { reason: 'unrelated', note: 'Ligue 11 98765-4321' });
    after(HOUR);
    const held = await review(s, { rating: 1, comment: 'O zap dela é 11 98765-4321' });

    const all = await queue();
    expect(all.counts).toEqual({ held: 1, reported: 1 });
    expect(all.items.map((i: { review_id: string }) => i.review_id)).toEqual([published.reviewId, held.reviewId]);
    expect(all.items[1]).toMatchObject({ kind: 'held', reason: 'personal_data', author_display: 'Ana S.', business_name: 'Studio Bela', professional_name: 'Bia Lopes', rating: 1 });
    expect(JSON.stringify(all)).not.toContain('98765');
    expect((await queue('?kind=reported')).items).toHaveLength(1);
  });

  it('publicar libera a retida: antes das 48 h ela espera, e depois aparece', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Pediram meu laudo' });
    expect((await decide(a.reviewId, 'keep')).json()).toMatchObject({ code: 'review.moderation_changed' });
    expect((await decide(a.reviewId, 'publish')).statusCode).toBe(204);
    expect(await shownOnPage(s)).toEqual([]);
    expect(await events(s, 'engagement.review.submitted.v1')).toMatchObject([{ low_rating: true }]);
    await publish();
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
    expect((await decide(a.reviewId, 'publish')).statusCode).toBe(404);
  });

  it('manter encerra a denúncia e responde ao estabelecimento; a avaliação não muda', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Demorou' });
    await publish();
    await report(s.owner, a.reviewId);
    expect((await decide(a.reviewId, 'publish')).statusCode).toBe(409);
    expect((await decide(a.reviewId, 'keep', 'É uma opinião sobre o serviço.')).statusCode).toBe(204);
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
    expect((await teamList(s.owner))[0]).toMatchObject({ can_report: true, report: { state: 'rejected', decision_note: 'É uma opinião sobre o serviço.' } });
  });

  it('remover tira da página e da média, guarda o texto, audita e avisa os dois lados', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Texto denunciado' });
    await publish();
    await report(s.owner, a.reviewId, { reason: 'offensive' });
    expect((await decide(a.reviewId, 'remove', '')).statusCode).toBe(400);
    expect((await decide(a.reviewId, 'remove', 'Ofende a Bia, 11 98765-4321')).statusCode).toBe(400);
    expect((await decide(a.reviewId, 'remove', 'Ofende quem atendeu.')).statusCode).toBe(204);

    expect(await shownOnPage(s)).toEqual([]);
    expect(await counted(s)).toBe(0);
    expect(await teamList(s.owner)).toEqual([]);
    expect(await context(a)).toMatchObject({ review: { state: 'removed' }, moderation: { status: 'removed', note: 'Ofende quem atendeu.' }, can_edit: true });
    const row = await spaces.tenant(s.tenantId).selectFrom('engagement_review_decision').selectAll().where('review_id', '=', uuidToBin(a.reviewId)).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ decision: 'remove', basis: 'offensive', comment: 'Texto denunciado', rating: 1 });
    expect(await events(s, 'engagement.review_report.decided.v1')).toMatchObject([{ review_id: a.reviewId, appointment_id: a.appointmentId, decision: 'remove', reason: 'Ofende quem atendeu.' }]);
    const audit = await readAuditOutbox(spaces.tenant(s.tenantId) as unknown as Kysely<unknown>, 'engagement');
    expect(audit).toMatchObject([{ action: 'admin.review.moderate', tenant_id: s.tenantId, target: { id: a.reviewId }, justification: 'Ofende quem atendeu.', details: { decision: 'remove', basis: 'offensive' } }]);
    expect(JSON.stringify(audit)).not.toContain('Texto denunciado');
  });

  it('depois de removida, o autor corrige e reenvia: precisa mudar o texto e esperar 48 h de novo (D66)', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Seu idiota, demorou' });
    await decide(a.reviewId, 'remove', 'Tem ofensa.');
    after(47 * HOUR);
    expect((await mine(a, 'PATCH', { rating: 1, comment: 'Seu idiota, demorou' })).json()).toMatchObject({ code: 'review.removed_by_moderation' });
    expect((await mine(a, 'PATCH', { rating: 1, comment: 'Demorou' })).json()).toMatchObject({ state: 'scheduled' });
    after(2 * HOUR);
    await runPublish();
    expect(await shownOnPage(s)).toEqual([]);
    await publish();
    expect(await shownOnPage(s)).toEqual([a.reviewId]);
  });

  it('só o Suporte modera; com a função desligada, a tela não existe', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Seu idiota' });
    for (const role of ['finance_ops', 'growth', 'sre']) expect((await decide(a.reviewId, 'remove', 'x', admin(role))).statusCode).toBe(403);
    expect((await decide(a.reviewId, 'remove', 'x', s.owner)).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: QUEUE })).statusCode).toBe(401);
    world.enabled = false;
    for (const url of [QUEUE, TERMS]) expect((await app.inject({ method: 'GET', url, headers: support })).statusCode).toBe(404);
    expect((await decide(a.reviewId, 'remove')).statusCode).toBe(404);
  });

  it('muitas retenções ao mesmo tempo não esgotam as conexões do domínio', async () => {
    const s = await salon();
    await Promise.all(Array.from({ length: 20 }, () => review(s, { rating: 1, comment: 'Seu idiota' })));
    expect((await queue()).counts.held).toBe(20);
  });

  it('a rodada periódica repõe a linha que faltou na fila e tira a que sobrou', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Seu idiota' });
    await spaces.global.deleteFrom('engagement_moderation_queue').execute();
    await spaces.global.insertInto('engagement_moderation_queue').values({ review_id: uuidToBin(newId()), tenant_id: uuidToBin(s.tenantId), kind: 'held', due_at: world.now }).execute();
    await moderationQueueJob({ spaces: () => spaces, now: () => world.now }).run(spaces.global);
    const rows = await spaces.global.selectFrom('engagement_moderation_queue').selectAll().where('tenant_id', '=', uuidToBin(s.tenantId)).execute();
    expect(rows).toMatchObject([{ review_id: uuidToBin(a.reviewId), kind: 'held' }]);
  });
});

describe('termos e limites da triagem (G31)', () => {
  const terms = async () => {
    const body = (await app.inject({ method: 'GET', url: TERMS, headers: support })).json();
    expectContract(TERMS, 'get', body);
    return body;
  };
  const save = (payload: object, headers = support) => app.inject({ method: 'PUT', url: TERMS, headers, payload });

  it('cada mudança cria uma versão, vale no envio seguinte, fica na trilha e não atropela a de outra pessoa', async () => {
    const s = await salon();
    const { current } = await terms();
    expect(current.spike_min).toBe(5);
    const next = { base_version: current.version, offensive: [...current.offensive, ' Picareta '], health: current.health, spike_min: 8 };
    const saved = await save(next);
    expect(saved.statusCode, saved.body).toBe(200);
    expectContract(TERMS, 'put', saved.json());
    expect(saved.json()).toMatchObject({ version: current.version + 1, spike_min: 8 });
    expect(saved.json().offensive).toContain('picareta');
    expect((await save(next)).json()).toMatchObject({ code: 'review.terms_changed' });
    expect((await terms()).versions).toHaveLength(2);

    const a = await review(s, { rating: 1, comment: 'Que PICARETA' });
    expect(await context(a)).toMatchObject({ moderation: { reason: 'offensive' } });
    expect(await readAuditOutbox(spaces.global as unknown as Kysely<unknown>, 'engagement')).toMatchObject([{ action: 'admin.review.terms.update', details: { spike_min: 8 } }]);
  });

  it('recusa lista ou limite inválido e outros perfis', async () => {
    const { current } = await terms();
    const base = { base_version: current.version, offensive: current.offensive, health: current.health };
    for (const bad of [{ ...base, spike_min: 0 }, { ...base, spike_min: 5, offensive: ['x'] }]) expect((await save(bad)).statusCode).toBe(400);
    expect((await save({ ...base, spike_min: 5 }, admin('sre'))).statusCode).toBe(403);
  });
});

it.each([
  ['quinta-feira', '2026-11-26T14:00:00Z', '2026-12-01T14:00:00.000Z'],
  ['sexta à noite em Brasília', '2026-11-28T02:00:00Z', '2026-12-03T02:00:00.000Z'],
  ['sábado', '2026-11-28T14:00:00Z', '2026-12-02T14:00:00.000Z'],
])('o prazo de quem entra na fila na %s pula o fim de semana', (_day, from, due) => {
  expect(decisionDue(new Date(from)).toISOString()).toBe(due);
});

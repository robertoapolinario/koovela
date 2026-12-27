import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { GATEWAY_TOKEN_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import type { EngagementPorts, StorefrontPort } from '../../clients/ports.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { applyEngagementEnded } from '../../events/workforce.ts';
import { engagementPlugin } from '../../plugin.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { syncRatingSummary, syncRatingSummaryJob } from '../projections/summary.ts';
import { publishReviewsJob, rebuildRatingsJob } from './publish.ts';

/** História 2 da spec 016 (T015 a T020): publicação em 48 h, nota de 12 meses e o que o público vê. MySQL real, da rota à rota. */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const START = new Date('2026-11-28T14:00:00Z');
const SERVICE_TOKEN = 's'.repeat(40);

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;

const world = { health: false, enabled: true, live: true, now: START };
const slugs = new Map<string, string>();
const ports: EngagementPorts = {
  consumer: async () => ({ name: 'Ana Souza', pre_registered: false }),
  businesses: async () => [...slugs.keys()].map((business_id) => ({ business_id, health_restrictions: world.health })),
};
const storefront: StorefrontPort = { visibleBusinesses: async () => (world.live && !world.health ? [...slugs].map(([business_id, slug]) => ({ business_id, slug })) : []) };
const jobDeps = { spaces: () => spaces, now: () => world.now };
const summaryDeps = { ...jobDeps, storefront: () => storefront, enabled: async () => () => world.enabled };

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, { spaces, ports, storefront, gatewayToken: GW_TOKEN, serviceToken: SERVICE_TOKEN, enabled: () => world.enabled, now: () => world.now });
});
beforeEach(() => {
  Object.assign(world, { health: false, enabled: true, live: true, now: START });
  slugs.clear();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

type Salon = Pick<Appointment, 'tenantId' | 'businessId' | 'branchId' | 'professionalId'> & { slug: string };
async function salon(tenantId?: string): Promise<Salon> {
  const a = appointment(tenantId ?? (await env.provision()));
  const slug = `salao-${a.businessId}`;
  slugs.set(a.businessId, slug);
  return { tenantId: a.tenantId, businessId: a.businessId, branchId: a.branchId, professionalId: a.professionalId, slug };
}

const mine = (a: Appointment, method: 'POST' | 'PATCH' | 'DELETE', payload?: Record<string, unknown>) =>
  app.inject({
    method,
    url: `/v1/consumer/appointments/${a.appointmentId}/review`,
    headers: { ...actorHeaders('consumer', a.consumerId), ...(method === 'POST' ? { 'idempotency-key': newId() } : {}) },
    ...(payload ? { payload } : {}),
  });

/** Atendimento concluído agora e avaliado em seguida, pelas mesmas portas da produção. */
async function review(s: Salon, payload: Record<string, unknown>, over: Partial<Appointment> = {}): Promise<Appointment> {
  const a = appointment(s.tenantId, { businessId: s.businessId, branchId: s.branchId, professionalId: s.professionalId, startAt: world.now, ...over });
  await applySchedulingEvent(spaces, completedEvent(a, world.now));
  const res = await mine(a, 'POST', payload);
  expect(res.statusCode).toBe(201);
  return a;
}
const publish = () => publishReviewsJob(jobDeps).run(spaces.global);
const after = (ms: number) => void (world.now = new Date(world.now.getTime() + ms));
async function published(s: Salon, ratings: readonly number[], over: Partial<Appointment> = {}): Promise<Appointment[]> {
  const list: Appointment[] = [];
  for (const rating of ratings) list.push(await review(s, { rating, comment: `nota ${rating}` }, over));
  after(48 * HOUR);
  await publish();
  return list;
}

const visit = (s: Salon, path: string, tenantId = s.tenantId) => app.inject({ method: 'GET', url: `/v1/public/${s.slug}/${path}`, headers: { [GATEWAY_TOKEN_HEADER]: GW_TOKEN, [TENANT_HEADER]: tenantId } });
const list = async (s: Salon, query = '') => (await visit(s, `reviews${query}`)).json();
const ratings = async (s: Salon) => (await visit(s, 'ratings')).json();
const leave = (s: Salon, professionalId: string) =>
  applyEngagementEnded(
    spaces,
    createEnvelope({ event_type: 'workforce.engagement.ended.v1', tenant_id: s.tenantId, actor: { type: 'user', id: newId() }, correlation_id: newId(), data: { professional_id: professionalId, person_id: null, business_id: s.businessId, branch_ids: [s.branchId], end_date: '2026-12-01' } }),
  );
const vitrine = async (scope: string, id: string) => {
  const res = await app.inject({ method: 'GET', url: `/v1/internal/ratings?scope=${scope}&ids=${id}`, headers: { authorization: `Bearer ${SERVICE_TOKEN}` } });
  expect(res.statusCode).toBe(200);
  return res.json().items;
};

describe('publicação 48 h depois do envio (REQ-AVA-010)', () => {
  it('não aparece antes e aparece sozinha no prazo, com um evento só', async () => {
    const s = await salon();
    const a = await review(s, { rating: 5, comment: 'Amei' });
    after(48 * HOUR - 1);
    await publish();
    expect((await list(s)).items).toEqual([]);
    expect((await ratings(s)).business.count_12m).toBe(0);
    after(1);
    await publish();
    await publish();
    expect((await list(s)).items).toHaveLength(1);
    expect((await ratings(s)).business.count_12m).toBe(1);
    const events = (await outboxOf(spaces, s.tenantId)).filter((e) => e.env.data.appointment_id === a.appointmentId);
    expect(events.map((e) => e.env.event_type)).toEqual(['engagement.review.submitted.v1', 'engagement.review.published.v1']);
    expect(events[1]?.env.data).toMatchObject({ rating: 5, visibility: 'public', business_id: s.businessId });
  });

  it('a removida antes do prazo nunca é publicada', async () => {
    const s = await salon();
    const a = await review(s, { rating: 1, comment: 'Mudei de ideia' });
    expect((await mine(a, 'DELETE')).statusCode).toBe(204);
    after(48 * HOUR);
    await publish();
    expect(await list(s)).toEqual({ summary: { average: null, count_12m: 0 }, items: [], next_cursor: null });
  });

  it('a de saúde nunca é publicada', async () => {
    const s = await salon();
    world.health = true;
    await review(s, { rating: 5, comment: 'Ótima consulta' });
    after(400 * DAY);
    await publish();
    // Mesmo que o negócio deixe a área da saúde, a avaliação nasceu privada.
    world.health = false;
    expect((await list(s)).items).toEqual([]);
    const row = await spaces.tenant(s.tenantId).selectFrom('engagement_review').select('state').executeTakeFirstOrThrow();
    expect(row.state).toBe('private');
  });
});

describe('nota dos últimos 12 meses (REQ-AVA-012 e 013)', () => {
  it('com 4 avaliações não há nota; com 5, a média tem uma casa', async () => {
    const s = await salon();
    await published(s, [5, 5, 4, 4]);
    expect((await ratings(s)).business).toEqual({ average: null, count_12m: 4 });
    await published(s, [5]);
    expect((await ratings(s)).business).toEqual({ average: 4.6, count_12m: 5 });
    expect((await list(s)).summary).toEqual({ average: 4.6, count_12m: 5 });
  });

  it('separa negócio, filial e profissional', async () => {
    const s = await salon();
    const other = { branchId: newId(), professionalId: newId() };
    await published(s, [5, 5, 5, 5, 5]);
    await published(s, [1, 1, 1, 1, 1], other);
    const r = await ratings(s);
    expect(r.visible).toBe(true);
    expect(r.business).toEqual({ average: 3, count_12m: 10 });
    expect(r.branches).toEqual(expect.arrayContaining([{ branch_id: s.branchId, average: 5, count_12m: 5 }, { branch_id: other.branchId, average: 1, count_12m: 5 }]));
    expect(r.professionals).toEqual(expect.arrayContaining([{ professional_id: s.professionalId, average: 5, count_12m: 5 }, { professional_id: other.professionalId, average: 1, count_12m: 5 }]));
    expect((await list(s, `?professional_id=${other.professionalId}`)).summary).toEqual({ average: 1, count_12m: 5 });
    expect((await list(s, `?branch_id=${s.branchId}`)).items.every((i: { rating: number }) => i.rating === 5)).toBe(true);
  });

  it('editar e remover uma publicada mudam a nota na hora, sem adiar nem esconder a editada', async () => {
    const s = await salon();
    const [first, second] = await published(s, [5, 5, 5, 5, 5, 5]);
    expect((await mine(first!, 'PATCH', { rating: 2, comment: 'Pensei melhor' })).statusCode).toBe(200);
    expect((await ratings(s)).business).toEqual({ average: 4.5, count_12m: 6 });
    expect((await list(s)).items.find((i: { comment: string }) => i.comment === 'Pensei melhor')).toMatchObject({ rating: 2, edited: true });
    expect((await mine(second!, 'DELETE')).statusCode).toBe(204);
    expect((await ratings(s)).business).toEqual({ average: 4.4, count_12m: 5 });
    expect((await list(s)).items).toHaveLength(5);
  });

  it('a que passa de 12 meses sai da nota na reconstrução diária e continua na lista', async () => {
    const s = await salon();
    await published(s, [1]);
    after(200 * DAY);
    await published(s, [5, 5, 5, 5, 5]);
    expect((await ratings(s)).business).toEqual({ average: 4.3, count_12m: 6 });
    after(170 * DAY);
    await rebuildRatingsJob(jobDeps).run(spaces.global);
    expect((await ratings(s)).business).toEqual({ average: 5, count_12m: 5 });
    expect((await list(s)).items).toHaveLength(6);
  });

  it('a reconstrução corrige uma nota desviada', async () => {
    const s = await salon();
    await published(s, [4, 4, 4, 4, 4]);
    const before = await ratings(s);
    await spaces.tenant(s.tenantId).updateTable('engagement_rating_projection').set({ sum_12m: 999 }).execute();
    await rebuildRatingsJob(jobDeps).run(spaces.global);
    expect(await ratings(s)).toEqual(before);
  });
});

describe('a lista pública', () => {
  it('mostra só o que é público: sem id do consumidor nem do atendimento', async () => {
    const s = await salon();
    await review(s, { rating: 4, tags: ['result'], comment: 'Amei o corte!', show_first_name: false });
    after(48 * HOUR);
    await publish();
    const { items } = await list(s);
    expect(items).toEqual([
      { review_id: expect.any(String), rating: 4, tags: ['result'], comment: 'Amei o corte!', author_display: 'cliente Koovela', service_month: '2026-11', item_id: expect.any(String), professional_id: s.professionalId, edited: false },
    ]);
  });

  it('a nota sem comentário conta na média e não vira item', async () => {
    const s = await salon();
    await review(s, { rating: 5 });
    after(48 * HOUR);
    await publish();
    expect(await list(s)).toMatchObject({ summary: { count_12m: 1 }, items: [] });
  });

  it('pagina da mais nova para a mais antiga, sem repetir nem pular as publicadas no mesmo instante', async () => {
    const s = await salon();
    await published(s, [1, 1, 1]);
    await published(s, Array.from({ length: 20 }, () => 5));
    const seen: { review_id: string; rating: number }[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: { items: typeof seen; next_cursor: string | null } = await list(s, cursor ? `?cursor=${cursor}` : '');
      seen.push(...page.items);
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen.map((i) => i.review_id)).size).toBe(23);
    expect(seen.map((i) => i.rating)).toEqual([...Array.from({ length: 20 }, () => 5), 1, 1, 1]);
  });

  it.each(['?cursor=abc', '?branch_id=1', '?professional_id=x', '?consumer_id=y'])('recusa o filtro %s', async (query) => {
    expect((await visit(await salon(), `reviews${query}`)).statusCode).toBe(400);
  });

  it('quem saiu perde o perfil público e continua na média do negócio', async () => {
    const s = await salon();
    await published(s, [5, 5, 5, 5, 4]);
    await leave(s, s.professionalId);
    const r = await ratings(s);
    expect(r.professionals).toEqual([]);
    expect(r.business).toEqual({ average: 4.8, count_12m: 5 });
    const all = await list(s);
    expect(all.items).toHaveLength(5);
    expect(all.items.every((i: { professional_id: string | null }) => i.professional_id === null)).toBe(true);
    expect(await list(s, `?professional_id=${s.professionalId}`)).toEqual({ summary: { average: null, count_12m: 0 }, items: [], next_cursor: null });
  });
});

describe('quando a página não mostra avaliações', () => {
  const nothing = { visible: false, business: { average: null, count_12m: 0 }, branches: [], professionals: [] };

  it.each([
    ['suspenso ou despublicado', () => void (world.live = false)],
    ['de saúde', () => void (world.health = true)],
  ])('negócio %s não devolve nada, e volta quando a situação muda', async (_name, change) => {
    const s = await salon();
    await published(s, [5, 5, 5, 5, 5]);
    change();
    expect((await list(s)).items).toEqual([]);
    expect(await ratings(s)).toEqual(nothing);
    Object.assign(world, { live: true, health: false });
    expect((await list(s)).items).toHaveLength(5);
  });

  it('com a exibição desligada, nada na página nem na vitrine; as avaliações continuam guardadas', async () => {
    const s = await salon();
    await published(s, [5, 5, 5, 5, 5]);
    await syncRatingSummary(summaryDeps, s.tenantId);
    expect(await vitrine('business', s.businessId)).toHaveLength(1);
    const set = (show_reviews_on_page: boolean) => spaces.tenant(s.tenantId).insertInto('engagement_review_settings').values({ business_id: uuidToBin(s.businessId), show_reviews_on_page }).onDuplicateKeyUpdate({ show_reviews_on_page }).execute();
    await set(false);
    expect((await list(s)).items).toEqual([]);
    expect(await ratings(s)).toEqual(nothing);
    await syncRatingSummary(summaryDeps, s.tenantId);
    expect(await vitrine('business', s.businessId)).toEqual([]);
    await set(true);
    expect((await list(s)).items).toHaveLength(5);
  });

  it('com a função desligada, a rota não existe', async () => {
    const s = await salon();
    world.enabled = false;
    expect((await visit(s, 'reviews')).statusCode).toBe(404);
    expect((await visit(s, 'ratings')).statusCode).toBe(404);
  });

  it('sem o tenant resolvido pelo gateway, 404, mesmo que o cliente mande o cabeçalho', async () => {
    const s = await salon();
    for (const path of ['reviews', 'ratings']) {
      const res = await app.inject({ method: 'GET', url: `/v1/public/${s.slug}/${path}`, headers: { [TENANT_HEADER]: s.tenantId } });
      expect(res.statusCode).toBe(404);
    }
  });

  it('um tenant não lê as avaliações do profissional nem da filial de outro (CONST II)', async () => {
    const [a, b] = [await salon(), await salon()];
    await published(b, [5, 5, 5, 5, 5]);
    for (const query of [`?professional_id=${b.professionalId}`, `?branch_id=${b.branchId}`]) {
      expect(await list(a, query)).toEqual({ summary: { average: null, count_12m: 0 }, items: [], next_cursor: null });
    }
  });

  it('dois negócios do mesmo tenant não se misturam', async () => {
    const a = await salon();
    const b = await salon(a.tenantId);
    await published(a, [5, 5, 5, 5, 5]);
    expect((await list(b)).items).toEqual([]);
    expect((await list(b, `?professional_id=${a.professionalId}`)).summary.count_12m).toBe(0);
    expect((await ratings(b)).professionals).toEqual([]);
  });
});

describe('notas da vitrine, para a busca (spec 024)', () => {
  it('acompanham as páginas a cada rodada e não expõem quem saiu da vitrine', async () => {
    const s = await salon();
    await published(s, [5, 5, 4, 4]);
    const job = syncRatingSummaryJob(summaryDeps);
    expect(job.everyMs).toBeLessThanOrEqual(5 * 60_000);
    await job.run(spaces.global);
    expect(await vitrine('business', s.businessId)).toEqual([{ id: s.businessId, average: null, count_12m: 4 }]);
    await published(s, [5]);
    await job.run(spaces.global);
    expect(await vitrine('business', s.businessId)).toEqual([{ id: s.businessId, average: 4.6, count_12m: 5 }]);
    expect(await vitrine('professional', s.professionalId)).toEqual([{ id: s.professionalId, average: 4.6, count_12m: 5 }]);
    expect(await syncRatingSummary(summaryDeps, s.tenantId)).toBe(0);
    await leave(s, s.professionalId);
    await job.run(spaces.global);
    expect(await vitrine('professional', s.professionalId)).toEqual([]);
    world.live = false;
    await job.run(spaces.global);
    expect(await vitrine('business', s.businessId)).toEqual([]);
  });

  it('só outro serviço lê, de 1 a 100 por vez', async () => {
    const call = (query: string, token?: string) => app.inject({ method: 'GET', url: `/v1/internal/ratings?${query}`, headers: token ? { authorization: `Bearer ${token}` } : {} });
    const query = `scope=business&ids=${newId()}`;
    expect((await call(query)).statusCode).toBe(401);
    expect((await call(query, GW_TOKEN)).statusCode).toBe(401);
    expect((await call(query, SERVICE_TOKEN)).json()).toEqual({ items: [] });
    expect((await call('scope=tenant&ids=1', SERVICE_TOKEN)).statusCode).toBe(400);
    expect((await call(`scope=business&ids=${Array.from({ length: 101 }, newId).join(',')}`, SERVICE_TOKEN)).statusCode).toBe(400);
  });
});

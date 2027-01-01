import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, ownerHeaders, startWorkforceEnv, SVC_TOKEN, type WorkforceEnv } from './__tests__/workforce-env.ts';
import { workforcePlugin } from './plugin.ts';
import { endDueEngagements } from './professionals/professionals.ts';

let env: WorkforceEnv;
let app: FastifyInstance;
let now = new Date('2026-07-10T15:00:00.000Z');

beforeAll(async () => {
  env = await startWorkforceEnv();
  app = Fastify({ genReqId: () => newId() });
  await app.register(workforcePlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: env.ports,
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
    now: () => now,
  });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

// Segunda a sexta; 15/07/2026 é quarta e 16/07/2026 é quinta.
const WEEK = [1, 2, 3, 4, 5];

async function team() {
  now = new Date('2026-07-10T15:00:00.000Z');
  const tenantId = await env.provision();
  const { businessId, branchIds } = await env.seedBusiness(tenantId);
  const branchId = branchIds[0]!;
  const add = async (name: string, start: string, end: string) => {
    const person = newId();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/professionals',
      headers: ownerHeaders(tenantId),
      payload: { business_id: businessId, branch_ids: [branchId], display_name: name, engagement_kind: 'commissioned', start_date: '2026-07-01' },
    });
    const id = res.json().professional_id as string;
    await env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ person_id: uuidToBin(person) }).where('professional_id', '=', uuidToBin(id)).execute();
    const sched = await app.inject({
      method: 'POST',
      url: `/v1/tenant/professionals/${id}/schedules`,
      headers: ownerHeaders(tenantId),
      payload: { branch_id: branchId, valid_from: '2026-07-01', intervals: WEEK.map((weekday) => ({ weekday, start, end })) },
    });
    expect(sched.statusCode).toBeLessThan(300);
    return { id, person };
  };
  const a = await add('Ana', '09:00', '12:00');
  const b = await add('Bia', '13:00', '18:00');
  const work = async (proId: string, date: string) => {
    const r = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/professionals/${proId}/work-intervals?branch_id=${branchId}&from=${date}T03:00:00Z&to=${date}T23:59:00Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(r.statusCode).toBe(200);
    return r.json() as { version: string; intervals: { start: string; end: string }[] };
  };
  const hours = async (proId: string, date: string) => (await work(proId, date)).intervals.map((i) => `${i.start.slice(11, 16)}-${i.end.slice(11, 16)}`);
  const events = async (type: string) =>
    (await env.spaces.tenant(tenantId).selectFrom('workforce_outbox').selectAll().execute())
      .map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { event_type: string; data: Record<string, unknown> })
      .filter((e) => e.event_type === type)
      .map((e) => e.data);
  return { tenantId, branchId, a, b, work, hours, events };
}

describe('troca de turno aprovada (007 US4, T043; REQ-EQP-033)', () => {
  it('muda a escala dos dois nos dois dias, e só neles', async () => {
    const t = await team();
    const pro = (person: string) => ownerHeaders(t.tenantId, { roles: ['professional'], branchScope: [t.branchId], accountId: person });
    const before = await t.work(t.a.id, '2026-07-15');
    const swap = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/shift-swaps',
        headers: pro(t.a.person),
        payload: { branch_id: t.branchId, peer_id: t.b.id, date_a: '2026-07-15', date_b: '2026-07-16' },
      })
    ).json();
    const step = (name: string, headers: Record<string, string>) => app.inject({ method: 'POST', url: `/v1/tenant/shift-swaps/${swap.swap_id}/${name}`, headers });
    expect((await step('accept', pro(t.b.person))).statusCode).toBe(200);
    expect(await t.hours(t.a.id, '2026-07-15')).toEqual(['12:00-15:00']); // aceita ainda não vale

    expect((await step('approve', ownerHeaders(t.tenantId))).statusCode).toBe(200);
    expect(await t.hours(t.a.id, '2026-07-15')).toEqual([]);
    expect(await t.hours(t.b.id, '2026-07-15')).toEqual(['12:00-15:00', '16:00-21:00']);
    expect(await t.hours(t.a.id, '2026-07-16')).toEqual(['12:00-15:00', '16:00-21:00']);
    expect(await t.hours(t.b.id, '2026-07-16')).toEqual([]);
    expect(await t.hours(t.a.id, '2026-07-17')).toEqual(['12:00-15:00']);
    expect((await t.work(t.a.id, '2026-07-15')).version).not.toBe(before.version);

    // A agenda relê os dois nos dois dias; só quem cede pode ter agendamento afetado.
    const changed = (await t.events('workforce.availability.changed.v1')).filter((e) => e.cause === 'swap');
    expect(changed).toHaveLength(4);
    expect(changed.filter((e) => e.affects_appointments === false).map((e) => [e.professional_id, e.from])).toEqual(
      expect.arrayContaining([
        [t.b.id, '2026-07-15T03:00:00.000Z'],
        [t.a.id, '2026-07-16T03:00:00.000Z'],
      ]),
    );
  });
});

describe('encerramento com data futura (007 US8, T058; REQ-EQP-062)', () => {
  it('o colaborador atende até a data; depois dela a tarefa encerra, tira o papel e avisa', async () => {
    const t = await team();
    const end = (body: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/v1/tenant/professionals/${t.a.id}/end`, headers: ownerHeaders(t.tenantId), payload: body });
    const res = await end({ end_date: '2026-07-15' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'active', end_date: '2026-07-15' });
    expect(await t.hours(t.a.id, '2026-07-15')).toEqual(['12:00-15:00']);
    expect(await t.hours(t.a.id, '2026-07-16')).toEqual([]);
    expect(env.revokedRoles.some((r) => r.personId === t.a.person)).toBe(false);
    expect(await t.events('workforce.engagement.ended.v1')).toHaveLength(0);
    expect(await t.events('workforce.engagement.ending_scheduled.v1')).toMatchObject([{ professional_id: t.a.id, end_date: '2026-07-15' }]);

    const run = (at: string) => endDueEngagements({ tenant: env.spaces.tenant(t.tenantId), identity: () => env.ports.identity }, t.tenantId, new Date(at));
    expect(await run('2026-07-16T02:30:00.000Z')).toBe(0); // 23:30 do último dia em São Paulo
    expect(await run('2026-07-16T03:30:00.000Z')).toBe(1);
    expect(await run('2026-07-16T03:35:00.000Z')).toBe(0);

    expect(env.revokedRoles.some((r) => r.personId === t.a.person)).toBe(true);
    expect(await t.events('workforce.engagement.ended.v1')).toMatchObject([{ professional_id: t.a.id, end_date: '2026-07-15' }]);
    const list = await app.inject({ method: 'GET', url: '/v1/tenant/professionals', headers: ownerHeaders(t.tenantId) });
    expect(list.json().items.map((p: { professional_id: string }) => p.professional_id)).toEqual([t.b.id]);
  });

  it('a data pode mudar antes de chegar, e a identidade fora do ar não encerra pela metade', async () => {
    const t = await team();
    const end = (date: string) => app.inject({ method: 'POST', url: `/v1/tenant/professionals/${t.a.id}/end`, headers: ownerHeaders(t.tenantId), payload: { end_date: date } });
    await end('2026-07-14');
    await end('2026-07-16');
    expect(await t.hours(t.a.id, '2026-07-16')).toEqual(['12:00-15:00']);
    const tenant = env.spaces.tenant(t.tenantId);
    expect(await endDueEngagements({ tenant, identity: () => env.ports.identity }, t.tenantId, new Date('2026-07-15T12:00:00.000Z'))).toBe(0);
    const down = { ...env.ports.identity, revokeProfessionalRole: async () => Promise.reject(new Error('fora do ar')) };
    await expect(endDueEngagements({ tenant, identity: () => down }, t.tenantId, new Date('2026-07-17T12:00:00.000Z'))).rejects.toThrow('fora do ar');
    expect(await endDueEngagements({ tenant, identity: () => env.ports.identity }, t.tenantId, new Date('2026-07-17T12:05:00.000Z'))).toBe(1);
  });
});

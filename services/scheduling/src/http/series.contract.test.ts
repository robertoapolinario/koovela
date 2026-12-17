import { CreateSeriesFromAppointmentBody, CreateSeriesFromAppointmentResponse } from '@koovela/sdk/zod/series';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify, { type FastifyInstance } from 'fastify';
import { withFlag } from '@koovela/testing/with-flag';
import { describe, expect, it } from 'vitest';
import type { CreateSeriesInput } from '../series/create.ts';
import type { SeriesView } from '../series/view.ts';
import { problemHandler } from './problem.ts';
import { registerSeriesRoutes, type SeriesOps } from './series.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const BRANCH = '01900000-0000-7000-8000-000000000002';
const OTHER_BRANCH = '01900000-0000-7000-8000-000000000003';
const CONSUMER = '01900000-0000-7000-8000-000000000010';
const APPT = '01900000-0000-7000-8000-000000000099';
const SERIES = '01900000-0000-7000-8000-000000000077';

const view: SeriesView = {
  series_id: SERIES,
  state: 'active',
  rule: { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' },
  occurrences: [1, 2, 3, 4].map((n) => ({
    sequence: n,
    planned_start: new Date(Date.UTC(2026, 7, 3 + 7 * n, 13)).toISOString(),
    state: 'materialized' as const,
    appointment_id: n === 1 ? APPT : `01900000-0000-7000-8000-00000000010${n}`,
    alternatives: [],
    conflict_deadline: null,
  })),
  branch_id: BRANCH,
  consumer_id: CONSUMER,
  professional_id: null,
  item_kind: 'service',
  item_id: '01900000-0000-7000-8000-000000000055',
  local_time: '10:00',
  weekday: 1,
  timezone: 'America/Sao_Paulo',
  paused_until: null,
  end_reason: null,
};

function consumerHeaders() {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: CONSUMER, auth_time: Math.floor(Date.now() / 1000), session_id: '01900000-0000-7000-8000-000000000011' }),
    [ROLES_HEADER]: 'consumer',
  };
}

function staffHeaders(role: string, branchScope?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    'x-tenant-id': TENANT,
    [ACTOR_HEADER]: encodeActor({
      kind: 'staff',
      subject_id: '01900000-0000-7000-8000-000000000050',
      tenant_id: TENANT,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: '01900000-0000-7000-8000-000000000051',
    }),
    [ROLES_HEADER]: role,
    ...(branchScope ? { [BRANCH_SCOPE_HEADER]: branchScope } : {}),
  };
}

function build(released = true) {
  const calls: { tenantId: string; input: CreateSeriesInput }[] = [];
  const chosen: { tenantId: string; sequence: number; alternativeIndex: number; actor: { kind: string } }[] = [];
  const commands: { tenantId: string; command: string; until?: string | undefined; professionalId?: string | undefined; fromSequence?: number | undefined; feesAck?: boolean | undefined; actor: { kind: string } }[] = [];
  const changed: { tenantId: string; sequence: number; action: string; scope: string; start?: string | undefined; feesAck?: boolean | undefined; actor: { kind: string } }[] = [];
  const ops: SeriesOps = {
    async create(tenantId, input) {
      calls.push({ tenantId, input });
      return view;
    },
    listMine: async () => [view],
    listBranch: async (_t, q) => (q.branchId === BRANCH ? [view] : []),
    resolveAppointmentTenant: async (consumerId, appointmentId) => (consumerId === CONSUMER && appointmentId === APPT ? TENANT : null),
    resolveSeriesTenant: async (consumerId, seriesId) => (consumerId === CONSUMER && seriesId === SERIES ? TENANT : null),
    async chooseAlternative(tenantId, input) {
      chosen.push({ tenantId, ...input });
      return view;
    },
    async changeOccurrences(tenantId, input) {
      changed.push({ tenantId, ...input });
      return view;
    },
    async command(tenantId, input) {
      commands.push({ tenantId, ...input });
      return view;
    },
  };
  const app: FastifyInstance = Fastify();
  problemHandler(app);
  registerSeriesRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseSeriesOn: () => released,
    ops,
  });
  return { app, calls, chosen, changed, commands };
}

const body = { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' };

describe('contrato series.openapi.yaml (T010)', () => {
  it('createSeriesFromAppointment: corpo do contrato, 201 com Series válida e idempotente pela chave', async () => {
    expect(CreateSeriesFromAppointmentBody.safeParse(body).success).toBe(true);
    const { app, calls } = build();
    const req = { method: 'POST' as const, url: `/v1/consumer/appointments/${APPT}/series`, headers: { ...consumerHeaders(), 'idempotency-key': 'k-1' }, payload: body };
    const r1 = await app.inject(req);
    expect(r1.statusCode).toBe(201);
    expect(CreateSeriesFromAppointmentResponse.safeParse(r1.json()).success).toBe(true);
    const r2 = await app.inject(req);
    expect(r2.statusCode).toBe(201);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tenantId: TENANT, input: { appointmentId: APPT, creator: { kind: 'consumer', consumerId: CONSUMER } } });
  });

  it('createSeriesFromAppointment: sem Idempotency-Key, corpo inválido, agendamento de outro consumidor e sem consumidor', async () => {
    const { app, calls } = build();
    const url = `/v1/consumer/appointments/${APPT}/series`;
    expect((await app.inject({ method: 'POST', url, headers: consumerHeaders(), payload: body })).statusCode).toBe(400);
    const badN = await app.inject({ method: 'POST', url, headers: { ...consumerHeaders(), 'idempotency-key': 'k' }, payload: { ...body, after_n: 53 } });
    expect(badN.statusCode).toBe(400);
    const noN = await app.inject({ method: 'POST', url, headers: { ...consumerHeaders(), 'idempotency-key': 'k' }, payload: { ...body, after_n: undefined } });
    expect(noN.statusCode).toBe(400);
    const other = await app.inject({
      method: 'POST',
      url: '/v1/consumer/appointments/01900000-0000-7000-8000-000000000098/series',
      headers: { ...consumerHeaders(), 'idempotency-key': 'k' },
      payload: body,
    });
    expect(other.statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url, headers: { [GATEWAY_TOKEN_HEADER]: GW, 'idempotency-key': 'k' }, payload: body })).statusCode).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('listMySeries devolve as séries do consumidor', async () => {
    const { app } = build();
    const r = await app.inject({ method: 'GET', url: '/v1/consumer/series', headers: consumerHeaders() });
    expect(r.statusCode).toBe(200);
    const items = (r.json() as { items: unknown[] }).items;
    expect(items).toHaveLength(1);
    expect(CreateSeriesFromAppointmentResponse.safeParse(items[0]).success).toBe(true);
  });

  it('listBranchSeries e createSeriesByStaff: papéis da filial; colaborador não; filial fora do escopo é proibida', async () => {
    const { app, calls } = build();
    const ok = await app.inject({ method: 'GET', url: `/v1/tenant/series?branch_id=${BRANCH}&in_conflict=false`, headers: staffHeaders('receptionist', BRANCH) });
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as { items: unknown[] }).items).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/v1/tenant/series?branch_id=${BRANCH}`, headers: staffHeaders('professional') })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/tenant/series?branch_id=${OTHER_BRANCH}`, headers: staffHeaders('manager', BRANCH) })).statusCode).toBe(403);

    const created = await app.inject({ method: 'POST', url: '/v1/tenant/series', headers: staffHeaders('owner'), payload: { ...body, appointment_id: APPT } });
    expect(created.statusCode).toBe(201);
    expect(CreateSeriesFromAppointmentResponse.safeParse(created.json()).success).toBe(true);
    expect(calls.at(-1)!.input.creator.kind).toBe('staff');
    expect((await app.inject({ method: 'POST', url: '/v1/tenant/series', headers: staffHeaders('support'), payload: { ...body, appointment_id: APPT } })).statusCode).toBe(403);
  });

  it('changeOccurrence choose-alternative: consumidor dono e Recepção escolhem; alcance, chave e papel validados', async () => {
    const { app, chosen } = build();
    const url = `/v1/series/${SERIES}/occurrences/3/choose-alternative`;
    const payload = { scope: 'this', alternative_index: 1 };
    const ok = await app.inject({ method: 'POST', url, headers: { ...consumerHeaders(), 'idempotency-key': 'a-1' }, payload });
    expect(ok.statusCode).toBe(200);
    expect(CreateSeriesFromAppointmentResponse.safeParse(ok.json()).success).toBe(true);
    expect(chosen[0]).toMatchObject({ tenantId: TENANT, sequence: 3, alternativeIndex: 1, actor: { kind: 'consumer' } });

    const staff = await app.inject({ method: 'POST', url, headers: { ...staffHeaders('receptionist'), 'idempotency-key': 'a-2' }, payload });
    expect(staff.statusCode).toBe(200);
    expect(chosen[1]?.actor.kind).toBe('staff');

    expect((await app.inject({ method: 'POST', url, headers: consumerHeaders(), payload })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: { ...consumerHeaders(), 'idempotency-key': 'a-3' }, payload: { scope: 'whole_series', alternative_index: 0 } })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url, headers: { ...consumerHeaders(), 'idempotency-key': 'a-4' }, payload: { scope: 'this', alternative_index: 3 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url, headers: { ...staffHeaders('professional'), 'idempotency-key': 'a-5' }, payload })).statusCode).toBe(403);
    const other = await app.inject({
      method: 'POST',
      url: `/v1/series/01900000-0000-7000-8000-000000000078/occurrences/3/choose-alternative`,
      headers: { ...consumerHeaders(), 'idempotency-key': 'a-6' },
      payload,
    });
    expect(other.statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url, headers: { [GATEWAY_TOKEN_HEADER]: GW, 'idempotency-key': 'a-7' }, payload })).statusCode).toBe(401);
    expect(chosen).toHaveLength(2);
  });

  it('changeOccurrence reschedule e cancel: alcance explícito obrigatório, novo horário ao remarcar, ciência das multas repassada', async () => {
    const { app, changed } = build();
    const base = `/v1/series/${SERIES}/occurrences/4`;
    const start = '2030-09-02T14:00:00.000Z';
    const r1 = await app.inject({ method: 'POST', url: `${base}/reschedule`, headers: { ...consumerHeaders(), 'idempotency-key': 'r-1' }, payload: { scope: 'this_and_following', start } });
    expect(r1.statusCode).toBe(200);
    expect(CreateSeriesFromAppointmentResponse.safeParse(r1.json()).success).toBe(true);
    expect(changed[0]).toMatchObject({ tenantId: TENANT, sequence: 4, action: 'reschedule', scope: 'this_and_following', start, actor: { kind: 'consumer' } });

    const c1 = await app.inject({ method: 'POST', url: `${base}/cancel`, headers: { ...staffHeaders('manager'), 'idempotency-key': 'c-1' }, payload: { scope: 'whole_series', fees_ack: true } });
    expect(c1.statusCode).toBe(200);
    expect(changed[1]).toMatchObject({ action: 'cancel', scope: 'whole_series', feesAck: true, actor: { kind: 'staff' } });

    expect((await app.inject({ method: 'POST', url: `${base}/cancel`, headers: { ...consumerHeaders(), 'idempotency-key': 'c-2' }, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${base}/reschedule`, headers: { ...consumerHeaders(), 'idempotency-key': 'r-2' }, payload: { scope: 'this' } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: `${base}/move`, headers: { ...consumerHeaders(), 'idempotency-key': 'm-1' }, payload: { scope: 'this' } })).statusCode).toBe(400);
    expect(changed).toHaveLength(2);
  });

  it('seriesCommand: pausar com data, retomar, encerrar com ciência; troca de profissional só pela equipe', async () => {
    const { app, commands } = build();
    const url = (c: string) => `/v1/series/${SERIES}/${c}`;
    const p = await app.inject({ method: 'POST', url: url('pause'), headers: { ...consumerHeaders(), 'idempotency-key': 'p-1' }, payload: { until: '2030-09-30' } });
    expect(p.statusCode).toBe(200);
    expect(CreateSeriesFromAppointmentResponse.safeParse(p.json()).success).toBe(true);
    expect(commands[0]).toMatchObject({ tenantId: TENANT, command: 'pause', until: '2030-09-30', actor: { kind: 'consumer' } });
    expect((await app.inject({ method: 'POST', url: url('resume'), headers: { ...consumerHeaders(), 'idempotency-key': 'r-1' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: url('end'), headers: { ...consumerHeaders(), 'idempotency-key': 'e-1' }, payload: { fees_ack: true } })).statusCode).toBe(200);
    expect(commands[2]).toMatchObject({ command: 'end', feesAck: true });

    const professional = '01950000-0000-7000-8000-000000000099';
    const t = await app.inject({ method: 'POST', url: url('transfer-professional'), headers: { ...staffHeaders('manager'), 'idempotency-key': 't-1' }, payload: { professional_id: professional, from_sequence: 5 } });
    expect(t.statusCode).toBe(200);
    expect(commands[3]).toMatchObject({ command: 'transfer-professional', professionalId: professional, fromSequence: 5, actor: { kind: 'staff' } });

    expect((await app.inject({ method: 'POST', url: url('transfer-professional'), headers: { ...consumerHeaders(), 'idempotency-key': 't-2' }, payload: { professional_id: professional, from_sequence: 5 } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: url('pause'), headers: { ...consumerHeaders(), 'idempotency-key': 'p-2' }, payload: {} })).statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: url('archive'), headers: { ...consumerHeaders(), 'idempotency-key': 'x-1' } })).statusCode).toBe(400);
    expect(commands).toHaveLength(4);
  });

});

withFlag('scheduling.series', [true, false], (on, flags) => {
  it(on ? 'scheduling.series ligada: as rotas das séries respondem' : 'scheduling.series desligada: as rotas das séries respondem 404', async () => {
    const { app } = build(Boolean(flags['scheduling.series']));
    const r = await app.inject({ method: 'GET', url: `/v1/tenant/series?branch_id=${BRANCH}`, headers: staffHeaders('owner') });
    expect(r.statusCode).toBe(on ? 200 : 404);
    const c = await app.inject({ method: 'POST', url: `/v1/consumer/appointments/${APPT}/series`, headers: { ...consumerHeaders(), 'idempotency-key': 'k' }, payload: body });
    expect(c.statusCode).toBe(on ? 201 : 404);
  });
});

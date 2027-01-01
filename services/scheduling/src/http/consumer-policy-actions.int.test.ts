import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed, type Seeded } from '../__tests__/series-seed.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { createPolicyVersion } from '../policy/versions.ts';
import { materializeSeries } from '../series/materializer.ts';
import { pauseSeries } from '../series/lifecycle.ts';
import { changeOccurrences } from '../series/scope.ts';

const EARLY = new Date('2026-08-01T12:00:00.000Z');
const LATE = new Date('2026-08-03T12:00:00.000Z'); // 3 h antes
const START = '2026-08-03T15:00:00.000Z';

let env: SchedulingEnv;
let app: FastifyInstance;
let now = EARLY;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
  app = Fastify({ genReqId: () => newId() });
  await app.register(schedulingPlugin, {
    spaces: env.spaces,
    ports: env.ports,
    redis: async () => env.redis,
    crypto: testNoteCrypto(),
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
    releaseAppointmentsOn: () => true,
    now: () => now,
  });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

async function policy(s: Seeded, opts: { readonly limit: number | null; readonly block: boolean }) {
  await createPolicyVersion(s.deps.tenant, {
    tenantId: s.tenantId,
    businessId: s.businessId,
    authorId: newId(),
    authorProfile: 'owner',
    ip: '127.0.0.1',
    requestId: newId(),
    correlationId: newId(),
    freeCancelHours: 24,
    freeRescheduleHours: 24,
    rescheduleLimit: opts.limit,
    lateCancelFeePct: 0,
    noShowFeePct: 0,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: opts.block,
    feeForm: 'record_only',
    depositKind: 'percent',
    depositValue: 0n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom: new Date('2026-07-01T00:00:00.000Z'),
    now: new Date('2026-07-01T00:00:00.000Z'),
  });
}

async function confirmed(opts: { readonly limit: number | null; readonly block: boolean }) {
  now = EARLY;
  const s = await seed(env, {});
  await policy(s, opts);
  const consumerId = newId();
  const common = { projections: env.spaces.projections, ports: env.ports, now: () => now };
  const draft = await createDraftAppointment(
    { ...common, tenant: s.deps.tenant, getRedis: async () => env.redis },
    { tenantId: s.tenantId, slug: `slug-${s.tenantId.slice(0, 8)}`, consumerId, branchId: s.branchId, itemKind: 'service', itemId: s.itemId, professionalId: s.proId, startIso: START, src: 'direct', channel: 'consumer_app', correlationId: newId() },
  );
  await confirmMyAppointment({ ...common, tenantFor: (t) => env.spaces.tenant(t), noteCrypto: testNoteCrypto() }, { appointmentId: draft.appointment_id, consumerId, correlationId: newId() });
  return { s, consumerId, id: draft.appointment_id };
}

type Booked = Awaited<ReturnType<typeof confirmed>>;
const headers = (consumerId: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: newId(), auth_time: Math.floor(now.getTime() / 1000) }),
  [ROLES_HEADER]: 'consumer',
  'idempotency-key': newId(),
});
const view = async (b: Booked) => (await app.inject({ method: 'GET', url: `/v1/consumer/appointments/${b.id}`, headers: headers(b.consumerId) })).json();
const cancel = (b: Booked) => app.inject({ method: 'POST', url: `/v1/consumer/appointments/${b.id}/cancel`, headers: headers(b.consumerId), payload: {} });
const move = (b: Booked, id: string, start: string) => app.inject({ method: 'POST', url: `/v1/consumer/appointments/${id}/reschedule`, headers: headers(b.consumerId), payload: { start } });
const stateOf = async (b: Booked) =>
  (await b.s.deps.tenant.selectFrom('scheduling_appointment').select('state').where('appointment_id', '=', uuidToBin(b.id)).executeTakeFirstOrThrow()).state;
const evaluate = async (b: Booked, id: string) =>
  (await app.inject({ method: 'POST', url: '/v1/internal/scheduling/policy/evaluate', headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: b.s.tenantId }, payload: { appointment_id: id, at: now.toISOString() } })).json();

describe('a política vale para o que o consumidor faz pelo app (010 US3, T023; REQ-POL-001/020)', () => {
  it('fora do prazo com o bloqueio ligado, não cancela nem remarca, e a tela não oferece as ações', async () => {
    const b = await confirmed({ limit: null, block: true });
    expect((await view(b)).allowed_actions).toEqual(['reschedule', 'cancel', 'add_to_calendar']);

    now = LATE;
    const v = await view(b);
    expect(v.allowed_actions).toEqual(['add_to_calendar']);
    expect(v.policy_consequences).toMatchObject({ can_cancel: false, can_reschedule: false });
    const refused = await cancel(b);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('scheduling.policy_disallowed');
    const moved = await move(b, b.id, '2026-08-04T15:00:00.000Z');
    expect(moved.statusCode).toBe(409);
    expect(moved.json().code).toBe('scheduling.reschedule_not_allowed');
    expect(await stateOf(b)).toBe('CONFIRMADO');

    // O link de gestão (011) entra pela rota interna e segue a mesma regra.
    const link = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/appointments/${b.id}/cancel`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: b.s.tenantId },
      payload: { consumer_id: b.consumerId },
    });
    expect(link.statusCode).toBe(409);
  });

  it('fora do prazo sem o bloqueio, remarcar sai e cancelar continua', async () => {
    const b = await confirmed({ limit: null, block: false });
    now = LATE;
    expect((await view(b)).allowed_actions).toEqual(['cancel', 'add_to_calendar']);
    expect((await cancel(b)).statusCode).toBe(200);
  });

  it('negócio indisponível não prende o consumidor: cancela mesmo com o bloqueio', async () => {
    const b = await confirmed({ limit: null, block: true });
    now = LATE;
    await env.spaces.projections
      .updateTable('scheduling_consumer_appointments_index')
      .set({ establishment_unavailable: true })
      .where('appointment_id', '=', uuidToBin(b.id))
      .execute();
    expect((await view(b)).allowed_actions).toEqual(['cancel']);
    expect((await cancel(b)).statusCode).toBe(200);
  });

  it('no limite de remarcações, a próxima é recusada; a remarcação da equipe não conta', async () => {
    const b = await confirmed({ limit: 1, block: false });
    const staff = await rescheduleAppointment(
      { tenantFor: (t) => env.spaces.tenant(t), projections: env.spaces.projections, ports: env.ports, getRedis: async () => env.redis, now: () => now },
      { appointmentId: b.id, actorType: 'staff', actorId: newId(), tenantId: b.s.tenantId, startIso: '2026-08-04T15:00:00.000Z', reason: 'agenda', correlationId: newId() },
    );
    expect((await evaluate(b, staff.appointment_id)).reschedules_left).toBe(1);

    const first = await move(b, staff.appointment_id, '2026-08-05T15:00:00.000Z');
    expect(first.statusCode).toBe(200);
    const movedId = first.json().appointment_id as string;
    expect(first.json().allowed_actions).toEqual(['cancel', 'add_to_calendar']);
    expect(await evaluate(b, movedId)).toMatchObject({ reschedules_left: 0, can_reschedule: false, can_cancel: true });
    const second = await move(b, movedId, '2026-08-06T15:00:00.000Z');
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('scheduling.reschedule_not_allowed');
  });

  it('na série, a vez bloqueada recusa a mudança inteira antes de mexer em qualquer uma', async () => {
    const s = await seed(env, {});
    await policy(s, { limit: 0, block: true });
    await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
    const rows = () => s.deps.tenant.selectFrom('scheduling_appointment').select(['state', 'start_at']).where('consumer_id', '=', uuidToBin(s.consumerId)).orderBy('start_at').execute();
    const before = await rows();
    expect(before.length).toBeGreaterThan(1);
    const late = { ...s.deps, now: () => new Date(new Date(before[0]!.start_at).getTime() - 3_600_000) };
    const base = { tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer' as const, consumerId: s.consumerId }, correlationId: newId() };

    await expect(changeOccurrences(late, { ...base, sequence: 2, action: 'cancel', scope: 'whole_series', feesAck: true })).rejects.toMatchObject({ code: 'scheduling.policy_disallowed' });
    await expect(pauseSeries(late, { ...base, until: '2026-09-20', feesAck: true })).rejects.toMatchObject({ code: 'scheduling.policy_disallowed' });
    await expect(
      changeOccurrences(s.deps, { ...base, sequence: 2, action: 'reschedule', scope: 'this_and_following', start: '2026-08-10T16:00:00.000Z' }),
    ).rejects.toMatchObject({ code: 'scheduling.reschedule_not_allowed' });
    expect(await rows()).toEqual(before);
  });
});

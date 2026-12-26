import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed, type Seeded } from '../__tests__/series-seed.ts';
import { materializeSeries } from '../series/materializer.ts';
import { changeOccurrences } from '../series/scope.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

interface Event {
  readonly event_type: string;
  readonly data: { readonly appointment_id: string; readonly rescheduled_from_id: string | null; readonly start_at: string; readonly to_state: string; readonly reason_code: string | null };
}

async function appointmentEvents(s: Seeded): Promise<Event[]> {
  const rows = await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).where('event_type', 'like', 'scheduling.appointment.%').orderBy('created_at').execute();
  return rows.map((r) => ({ event_type: r.event_type, data: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload).data }));
}

async function moveThird(scope: 'this' | 'this_and_following'): Promise<{ s: Seeded; oldId: string; events: Event[] }> {
  const s = await seed(env, {});
  await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
  const old = await s.deps.tenant.selectFrom('scheduling_series_occurrence').select('appointment_id').where('series_id', '=', uuidToBin(s.seriesId)).where('sequence', '=', 3).executeTakeFirstOrThrow();
  const before = (await appointmentEvents(s)).length;
  await changeOccurrences(s.deps, {
    tenantId: s.tenantId,
    seriesId: s.seriesId,
    actor: { kind: 'consumer', consumerId: s.consumerId },
    correlationId: newId(),
    sequence: 3,
    action: 'reschedule',
    scope,
    start: '2026-08-10T16:00:00.000Z',
  });
  return { s, oldId: binToUuid(old.appointment_id as Buffer), events: (await appointmentEvents(s)).slice(before) };
}

describe('eventos da remarcação (REQ-AGE-023; spec 011, REQ-NOT-014)', () => {
  it('anuncia o agendamento novo, com o horário novo e a origem, na mesma transação do antigo', async () => {
    const { s, oldId, events } = await moveThird('this');
    const moved = events.filter((e) => e.data.appointment_id === oldId || e.data.rescheduled_from_id === oldId);
    expect(moved.map((e) => e.event_type).sort()).toEqual(['scheduling.appointment.confirmed.v1', 'scheduling.appointment.rescheduled.v1']);
    const confirmed = moved.find((e) => e.event_type === 'scheduling.appointment.confirmed.v1')!;
    expect(confirmed.data).toMatchObject({ rescheduled_from_id: oldId, start_at: '2026-08-10T16:00:00.000Z', to_state: 'CONFIRMADO' });
    expect(confirmed.data.appointment_id).not.toBe(oldId);
    // Uma vez só não tem evento de série: o motivo precisa ser diferente do da mudança em bloco, senão a 011 se cala.
    expect(confirmed.data.reason_code).toBe('Mudança de uma vez da série');
    const seriesEvents = await s.deps.tenant.selectFrom('scheduling_outbox').select('event_type').where('event_type', '=', 'scheduling.series.rule_changed.v1').execute();
    expect(seriesEvents).toHaveLength(0);
  });

  it('na mudança em bloco, os agendamentos levam o motivo da série, que tem o próprio aviso', async () => {
    const { events } = await moveThird('this_and_following');
    const confirmed = events.filter((e) => e.event_type === 'scheduling.appointment.confirmed.v1' && e.data.rescheduled_from_id);
    expect(confirmed.length).toBeGreaterThan(1);
    expect(new Set(confirmed.map((e) => e.data.reason_code))).toEqual(new Set(['Mudança da série']));
  });
});

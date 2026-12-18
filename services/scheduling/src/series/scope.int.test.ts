import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import type { Caller } from '../context.ts';
import { createPolicyVersion } from '../policy/versions.ts';
import { materializeSeries } from './materializer.ts';
import { changeOccurrences, type ChangeScopeInput } from './scope.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const seed = (opts: Parameters<typeof seedWith>[1] = {}) => seedWith(env, opts);
const run = (s: Seeded) => materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });

async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'o.planned_start', 'o.has_own_time', 'o.appointment_id', 'o.rule_version_id', 'a.state as appointment_state', 'a.start_at'])
    .where('o.series_id', '=', uuidToBin(s.seriesId))
    .orderBy('o.sequence')
    .execute();
}

const bySeq = async (s: Seeded, seq: number) => (await occurrences(s)).find((o) => o.sequence === seq)!;

function change(s: Seeded, input: Partial<ChangeScopeInput> & Pick<ChangeScopeInput, 'sequence' | 'action' | 'scope'>) {
  return changeOccurrences(s.deps, {
    tenantId: s.tenantId,
    seriesId: s.seriesId,
    actor: { kind: 'consumer', consumerId: s.consumerId },
    correlationId: newId(),
    ...input,
  });
}

function staff(s: Seeded): Caller {
  return { accountId: newId(), tenantId: s.tenantId, roles: ['receptionist'], branchScope: [s.branchId], ip: '127.0.0.1', requestId: newId(), correlationId: newId() };
}

/** Ocorrências semanais às 13:00 UTC (10:00 em São Paulo): 2ª = 03/08, 3ª = 10/08, 4ª = 17/08, 5ª = 24/08. */
describe('mudanças por alcance (T023; REQ-SER-030 a 034)', () => {
  it('"só esta" remarca uma ocorrência pela 009, marca horário próprio e não toca nas outras', async () => {
    const s = await seed();
    await run(s);
    const before = await occurrences(s);

    await change(s, { sequence: 3, action: 'reschedule', scope: 'this', start: '2026-08-10T16:00:00.000Z' });

    const after = await occurrences(s);
    const third = after.find((o) => o.sequence === 3)!;
    expect(third.start_at!.toISOString()).toBe('2026-08-10T16:00:00.000Z');
    expect(Boolean(third.has_own_time)).toBe(true);
    expect(third.appointment_state).toBe('CONFIRMADO');
    const oldThird = before.find((o) => o.sequence === 3)!;
    const old = await s.deps.tenant.selectFrom('scheduling_appointment').select('state').where('appointment_id', '=', oldThird.appointment_id!).executeTakeFirstOrThrow();
    expect(old.state).toBe('REAGENDADO');
    for (const o of after.filter((x) => x.sequence !== 3)) {
      const b = before.find((x) => x.sequence === o.sequence)!;
      expect(o.appointment_id && binToUuid(o.appointment_id)).toBe(b.appointment_id && binToUuid(b.appointment_id));
      expect(o.start_at?.toISOString()).toBe(b.start_at?.toISOString());
    }
    const changes = await s.deps.tenant.selectFrom('scheduling_series_change').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).execute();
    expect(changes.find((c) => c.kind === 'reschedule')).toMatchObject({ scope: 'this', from_sequence: 3, actor_kind: 'consumer' });
  });

  it('"esta e as próximas" grava nova versão da regra, reserva de novo e preserva horário próprio salvo escolha', async () => {
    const s = await seed();
    await run(s);
    await change(s, { sequence: 5, action: 'reschedule', scope: 'this', start: '2026-08-24T18:00:00.000Z' });

    await change(s, { sequence: 4, action: 'reschedule', scope: 'this_and_following', start: '2026-08-17T15:00:00.000Z' });
    const versions = await s.deps.tenant.selectFrom('scheduling_series_rule_version').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).orderBy('valid_from_sequence').execute();
    expect(versions.map((v) => [v.valid_from_sequence, v.local_time])).toEqual([
      [1, '10:00'],
      [4, '12:00'],
    ]);
    expect((await bySeq(s, 3)).start_at!.toISOString()).toBe('2026-08-10T13:00:00.000Z');
    expect((await bySeq(s, 4)).start_at!.toISOString()).toBe('2026-08-17T15:00:00.000Z');
    expect((await bySeq(s, 5)).start_at!.toISOString()).toBe('2026-08-24T18:00:00.000Z'); // horário próprio preservado

    await change(s, { sequence: 4, action: 'reschedule', scope: 'this_and_following', start: '2026-08-17T16:00:00.000Z', keepOwnTime: false });
    expect((await bySeq(s, 5)).start_at!.toISOString()).toBe('2026-08-24T16:00:00.000Z');
    const changes = await s.deps.tenant.selectFrom('scheduling_series_change').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).where('scope', '=', 'this_and_following').execute();
    expect(changes).toHaveLength(2);
    expect(changes.every((c) => c.previous_rule_version_id && c.new_rule_version_id)).toBe(true);
  });

  it('"esta e as próximas" para um horário que não cabe deixa as futuras em conflito, sem ocupar a agenda', async () => {
    const s = await seed();
    await run(s);
    const before = await occurrences(s);
    // 22:00 UTC fica fora do expediente (12:00–21:00 UTC)
    await change(s, { sequence: 4, action: 'reschedule', scope: 'this_and_following', start: '2026-08-17T22:00:00.000Z' });
    for (const seq of [4, 5]) {
      const o = await bySeq(s, seq);
      expect(o.state).toBe('in_conflict');
      expect(o.appointment_id).toBeNull();
      const old = before.find((x) => x.sequence === seq)!;
      const prev = await s.deps.tenant.selectFrom('scheduling_appointment').select('state').where('appointment_id', '=', old.appointment_id!).executeTakeFirstOrThrow();
      expect(prev.state).toBe('CANCELADO_ESTABELECIMENTO');
    }
    expect((await bySeq(s, 3)).state).toBe('materialized');
  });

  it('cancelar a série inteira mostra antes o total de multas e, com ciência, cancela as futuras e encerra', async () => {
    const s = await seed();
    await run(s);
    await createPolicyVersion(s.deps.tenant, {
      tenantId: s.tenantId,
      businessId: s.businessId,
      authorId: newId(),
      authorProfile: 'owner',
      ip: '127.0.0.1',
      requestId: newId(),
      correlationId: newId(),
      freeCancelHours: 168,
      freeRescheduleHours: 0,
      rescheduleLimit: null,
      lateCancelFeePct: 50,
      noShowFeePct: 0,
      graceMinutes: 15,
      blockAppCancelOutsideWindow: false,
      feeForm: 'record_only',
      depositKind: 'percent',
      depositValue: 0n,
      depositPaymentMinutes: 15,
      requireDepositAfterNoShows: null,
      serviceDepositModes: [],
      exceptions: [],
      validFrom: new Date(NOW.getTime() - 86_400_000),
      now: new Date(NOW.getTime() - 86_400_000),
    });

    const err = await change(s, { sequence: 2, action: 'cancel', scope: 'whole_series' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'series.fees_ack_required', status: 409 });
    expect((await bySeq(s, 2)).appointment_state).toBe('CONFIRMADO');

    await change(s, { sequence: 2, action: 'cancel', scope: 'whole_series', feesAck: true });
    for (const seq of [2, 3, 4, 5]) expect((await bySeq(s, seq)).appointment_state).toBe('CANCELADO_USUARIO');
    const series = await s.deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow();
    expect(series).toMatchObject({ state: 'ended', end_reason: 'manual' });
    expect((await run(s)).skippedReason).toBe('not_active');
  });

  it('desmarcada pelo estabelecimento: cancelamento da equipe sem multa e a série continua com 4 futuras', async () => {
    const s = await seed();
    await run(s);
    await changeOccurrences(s.deps, {
      tenantId: s.tenantId,
      seriesId: s.seriesId,
      sequence: 3,
      action: 'cancel',
      scope: 'this',
      actor: { kind: 'staff', caller: staff(s) },
      correlationId: newId(),
    });
    expect((await bySeq(s, 3)).appointment_state).toBe('CANCELADO_ESTABELECIMENTO');
    const fees = await s.deps.tenant.selectFrom('scheduling_policy_fee').selectAll().execute();
    expect(fees).toHaveLength(0);
    const r = await run(s);
    expect(r.materialized).toBe(1);
    expect((await bySeq(s, 6)).state).toBe('materialized');
    const series = await s.deps.tenant.selectFrom('scheduling_series').select('state').where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow();
    expect(series.state).toBe('active');
  });

  it('passado nunca muda e outra pessoa não enxerga a série', async () => {
    const s = await seed();
    await run(s);
    await expect(change(s, { sequence: 1, action: 'cancel', scope: 'this' })).rejects.toMatchObject({ code: 'series.occurrence_past' });
    await expect(
      changeOccurrences(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, sequence: 2, action: 'cancel', scope: 'this', actor: { kind: 'consumer', consumerId: newId() }, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.not_found' });
  });
});

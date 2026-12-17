import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { dailyWork, seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import type { Caller } from '../context.ts';
import { endSeries, pauseSeries, recountNoShows, resumeSeries, runLifecycleTick, transferProfessional } from './lifecycle.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const seed = (opts: Parameters<typeof seedWith>[1] = {}) => seedWith(env, opts);
const at = (s: Seeded, iso: string): MaterializerDeps => ({ ...s.deps, now: () => new Date(iso) });
const run = (s: Seeded, deps: MaterializerDeps = s.deps) => materializeSeries(deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const consumer = (s: Seeded) => ({ kind: 'consumer' as const, consumerId: s.consumerId });
const base = (s: Seeded) => ({ tenantId: s.tenantId, seriesId: s.seriesId, actor: consumer(s), correlationId: newId() });

async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'o.skip_reason', 'o.appointment_id', 'a.state as appointment_state', 'a.professional_id'])
    .where('o.series_id', '=', uuidToBin(s.seriesId))
    .orderBy('o.sequence')
    .execute();
}
const bySeq = async (s: Seeded, seq: number) => (await occurrences(s)).find((o) => o.sequence === seq)!;
const series = (s: Seeded) => s.deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow();
const changes = async (s: Seeded) =>
  (await s.deps.tenant.selectFrom('scheduling_series_change').select('kind').where('series_id', '=', uuidToBin(s.seriesId)).orderBy('at').execute()).map((c) => c.kind);

async function markAppointment(s: Seeded, seq: number, state: 'NO_SHOW' | 'CONCLUIDO') {
  const o = await bySeq(s, seq);
  await s.deps.tenant.updateTable('scheduling_appointment').set({ state }).where('appointment_id', '=', o.appointment_id!).execute();
}

/** Vezes semanais às 13:00 UTC: 2ª = 03/08, 3ª = 10/08, 4ª = 17/08, 5ª = 24/08 (NOW = 01/08). */
describe('ciclo de vida da série (T027; REQ-SER-040 a 043)', () => {
  it('pausa até uma data: as vezes do período ficam puladas, sem novas, e a série volta sozinha no dia seguinte', async () => {
    const s = await seed();
    await run(s);
    await pauseSeries(s.deps, { ...base(s), until: '2026-08-16' });

    for (const seq of [2, 3]) {
      const o = await bySeq(s, seq);
      expect(o).toMatchObject({ state: 'skipped', skip_reason: 'pause', appointment_state: 'CANCELADO_USUARIO' });
    }
    expect((await bySeq(s, 4)).state).toBe('materialized');
    const paused = await series(s);
    expect(paused.state).toBe('paused');
    expect(new Date(paused.paused_until!).toISOString()).toBe('2026-08-17T03:00:00.000Z');
    expect((await run(s)).skippedReason).toBe('not_active');

    expect(await runLifecycleTick(at(s, '2026-08-17T02:00:00.000Z'), { tenantId: s.tenantId })).toMatchObject({ resumed: 0 });
    expect(await runLifecycleTick(at(s, '2026-08-17T04:00:00.000Z'), { tenantId: s.tenantId })).toMatchObject({ resumed: 1 });
    const resumed = await series(s);
    expect(resumed).toMatchObject({ state: 'active', paused_until: null });
    expect((await occurrences(s)).filter((o) => o.state === 'materialized' && o.sequence >= 4)).toHaveLength(4);
    expect(await changes(s)).toEqual(expect.arrayContaining(['pause', 'resume']));
  });

  it('pausa acima de 90 dias, no passado ou fora de série ativa é recusada', async () => {
    const s = await seed();
    await run(s);
    await expect(pauseSeries(s.deps, { ...base(s), until: '2026-11-15' })).rejects.toMatchObject({ code: 'series.pause_too_long' });
    await expect(pauseSeries(s.deps, { ...base(s), until: '2026-07-30' })).rejects.toMatchObject({ code: 'series.pause_invalid' });
    await pauseSeries(s.deps, { ...base(s), until: '2026-10-29' });
    await expect(pauseSeries(s.deps, { ...base(s), until: '2026-08-20' })).rejects.toMatchObject({ code: 'series.not_active' });
    await expect(resumeSeries(s.deps, { ...base(s), actor: { kind: 'consumer', consumerId: newId() } })).rejects.toMatchObject({ code: 'series.not_found' });
  });

  it('faltas seguidas até o limite levam a pausada por faltas e liberam as futuras; concluída zera a contagem', async () => {
    const s = await seed();
    await run(s);
    const later = at(s, '2026-08-11T12:00:00.000Z');
    const input = { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() };

    await markAppointment(s, 2, 'NO_SHOW');
    expect(await recountNoShows(later, input)).toEqual({ consecutive: 1, paused: false });
    await markAppointment(s, 3, 'CONCLUIDO');
    expect(await recountNoShows(later, input)).toEqual({ consecutive: 0, paused: false });
    await markAppointment(s, 3, 'NO_SHOW');
    expect(await recountNoShows(later, input)).toEqual({ consecutive: 2, paused: true });
    // reprocessar o mesmo evento não pausa de novo nem muda a contagem
    expect(await recountNoShows(later, input)).toEqual({ consecutive: 2, paused: false });

    expect((await series(s)).state).toBe('paused_for_no_shows');
    for (const seq of [4, 5]) expect(await bySeq(s, seq)).toMatchObject({ state: 'skipped', skip_reason: 'no_show_pause', appointment_state: 'CANCELADO_ESTABELECIMENTO' });

    await resumeSeries(later, base(s));
    expect(await series(s)).toMatchObject({ state: 'active', consecutive_no_shows: 0 });
    expect(await changes(s)).toEqual(expect.arrayContaining(['pause_for_no_shows', 'resume']));
  });

  it('o limite de faltas vem da configuração da empresa (1 a 5)', async () => {
    const s = await seed();
    await run(s);
    await s.deps.tenant
      .insertInto('scheduling_series_settings')
      .values({ business_id: uuidToBin(s.businessId), consumer_create_allowed: true, no_show_pause_threshold: 1, updated_by: null, updated_at: new Date() })
      .execute();
    await markAppointment(s, 2, 'NO_SHOW');
    expect(await recountNoShows(at(s, '2026-08-04T12:00:00.000Z'), { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() })).toEqual({ consecutive: 1, paused: true });
  });

  it('encerrar pela pessoa cancela as futuras e não cria novas; a última vez encerra sozinha como concluída', async () => {
    const s = await seed();
    await run(s);
    await endSeries(s.deps, base(s));
    expect(await series(s)).toMatchObject({ state: 'ended', end_reason: 'manual' });
    for (const seq of [2, 3, 4, 5]) expect((await bySeq(s, seq)).appointment_state).toBe('CANCELADO_USUARIO');
    await expect(endSeries(s.deps, base(s))).rejects.toMatchObject({ code: 'series.not_active' });

    const f = await seed({ afterN: 3 });
    await run(f);
    expect((await occurrences(f)).map((o) => o.sequence)).toEqual([1, 2, 3]);
    expect(await runLifecycleTick(at(f, '2026-08-05T12:00:00.000Z'), { tenantId: f.tenantId })).toMatchObject({ finished: 0 });
    expect(await runLifecycleTick(at(f, '2026-08-11T12:00:00.000Z'), { tenantId: f.tenantId })).toMatchObject({ finished: 1 });
    expect(await series(f)).toMatchObject({ state: 'ended', end_reason: 'finished' });
  });

  it('passar a série a outro profissional a partir de uma vez remarca as futuras com ele, no mesmo horário', async () => {
    const s = await seed();
    await run(s);
    const other = newId();
    env.state.eligibleByBranchItem.set(`${s.branchId}:service:${s.itemId}`, [
      { professional_id: s.proId, person_id: null, display_name: 'Pro', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      { professional_id: other, person_id: null, display_name: 'Outra', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ] as never);
    env.state.workIntervalsByProBranch.set(`${other}:${s.branchId}`, { version: 'v1', intervals: dailyWork() });
    const caller: Caller = { accountId: newId(), tenantId: s.tenantId, roles: ['manager'], branchScope: [s.branchId], ip: '127.0.0.1', requestId: newId(), correlationId: newId() };

    await expect(transferProfessional(s.deps, { ...base(s), professionalId: other, fromSequence: 3 })).rejects.toMatchObject({ code: 'authz.forbidden' });
    await transferProfessional(s.deps, { ...base(s), actor: { kind: 'staff', caller }, professionalId: other, fromSequence: 3 });

    expect(binToUuid((await bySeq(s, 2)).professional_id!)).toBe(s.proId);
    for (const seq of [3, 4, 5]) {
      const o = await bySeq(s, seq);
      expect(o.appointment_state).toBe('CONFIRMADO');
      expect(binToUuid(o.professional_id!)).toBe(other);
    }
    expect(await changes(s)).toContain('transfer_professional');
  });
});

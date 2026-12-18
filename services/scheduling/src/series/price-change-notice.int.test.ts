import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import { endSeries } from './lifecycle.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import { getSeriesView } from './view.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const seed = () => seedWith(env, {});
const at = (s: Seeded, iso: string): MaterializerDeps => ({ ...s.deps, now: () => new Date(iso) });
const run = (s: Seeded, deps: MaterializerDeps = s.deps) => materializeSeries(deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const base = (s: Seeded) => ({ tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer' as const, consumerId: s.consumerId }, correlationId: newId() });

async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'a.state as appointment_state', 'a.price_snapshot_cents'])
    .where('o.series_id', '=', uuidToBin(s.seriesId))
    .orderBy('o.sequence')
    .execute();
}
const series = (s: Seeded) => s.deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow();

async function notices(s: Seeded) {
  const rows = await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute();
  return rows.filter((r) => r.event_type === 'scheduling.series.price_change_notice.v1' && JSON.stringify(r.payload).includes(s.seriesId));
}

/** Muda o preço do serviço da série no catálogo (006) a partir de agora. */
function changePrice(s: Seeded, cents: bigint) {
  const svc = env.state.services.get(s.itemId) as unknown as Record<string, unknown>;
  env.state.services.set(s.itemId, { ...svc, service_version_id: newId(), price: { amount_cents: cents, currency: 'BRL' } } as never);
}

/** Vezes semanais às 13:00 UTC: 2ª = 03/08, 3ª = 10/08, 4ª = 17/08, 5ª = 24/08, 6ª = 31/08 (NOW = 01/08). */
describe('aviso de mudança de preço ou política na série (T040; REQ-SER-013, SC-006; DF D59)', () => {
  it('avisa assim que a mudança vale, não cria a vez com o preço novo antes de 48 h e cria depois', async () => {
    const s = await seed();
    expect((await run(s)).materialized).toBe(4);
    expect(await notices(s)).toHaveLength(0);

    changePrice(s, 9500n);
    // Em 03/08 depois das 13:00 a 2ª já passou: a próxima a criar é a 6ª (31/08), com o preço novo. O aviso sai e ela fica de fora.
    const day3 = at(s, '2026-08-03T14:00:00.000Z');
    expect(await run(s, day3)).toMatchObject({ materialized: 0 });
    expect(await notices(s)).toHaveLength(1);
    expect((await notices(s))[0]!.payload).toMatchObject({
      data: { series_id: s.seriesId, previous_price_cents: 8000, new_price_cents: 9500, policy_changed: false, new_terms_from: '2026-08-05T14:00:00.000Z' },
    });
    expect((await occurrences(s)).map((o) => o.sequence)).toEqual([1, 2, 3, 4, 5]);

    // Ainda dentro das 48 h: nada é criado e o aviso não se repete.
    expect(await run(s, at(s, '2026-08-05T13:59:00.000Z'))).toMatchObject({ materialized: 0 });
    expect(await notices(s)).toHaveLength(1);
    const pending = await getSeriesView(s.deps.tenant, s.seriesId);
    expect(pending?.price_notice).toMatchObject({ new_terms_from: '2026-08-05T14:00:00.000Z', can_end_without_fees: true });

    // Passadas as 48 h: a vez é criada com o preço novo e o "encerrar sem custo" acaba.
    expect(await run(s, at(s, '2026-08-05T14:00:00.000Z'))).toMatchObject({ materialized: 1 });
    const occ = await occurrences(s);
    expect(occ.at(-1)).toMatchObject({ sequence: 6, state: 'materialized' });
    expect(String(occ.at(-1)!.price_snapshot_cents)).toBe('9500');
    expect((await series(s)).price_notice_applied_at).not.toBeNull();
    expect((await getSeriesView(s.deps.tenant, s.seriesId))?.price_notice?.can_end_without_fees).toBe(false);
    await expect(endSeries(at(s, '2026-08-06T10:00:00.000Z'), { ...base(s), withoutFees: true })).rejects.toMatchObject({ code: 'series.no_price_notice' });
    expect(await notices(s)).toHaveLength(1);
  });

  it('encerrar sem custo dentro do prazo cancela as vezes já criadas pelo estabelecimento e encerra a série', async () => {
    const s = await seed();
    await run(s);
    await expect(endSeries(s.deps, { ...base(s), withoutFees: true })).rejects.toMatchObject({ code: 'series.no_price_notice' });

    changePrice(s, 12000n);
    const day3 = at(s, '2026-08-03T14:00:00.000Z');
    await run(s, day3);
    expect(await notices(s)).toHaveLength(1);

    const view = await endSeries(at(s, '2026-08-04T10:00:00.000Z'), { ...base(s), withoutFees: true });
    expect(view.state).toBe('ended');
    // A 2ª (03/08) já passou e não muda; a 3ª a 5ª (10, 17 e 24/08) são canceladas sem multa.
    const future = (await occurrences(s)).filter((o) => o.sequence > 2);
    expect(future.map((o) => o.appointment_state)).toEqual(['CANCELADO_ESTABELECIMENTO', 'CANCELADO_ESTABELECIMENTO', 'CANCELADO_ESTABELECIMENTO']);
    expect((await series(s)).end_reason).toBe('manual');
  });
});

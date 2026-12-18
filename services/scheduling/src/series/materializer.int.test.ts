import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import type { SeriesFrequency } from '../db.ts';
import { materializeSeries, listSeriesNeedingMaterialization, type MaterializerDeps } from './materializer.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const NOW = new Date('2026-08-01T10:00:00.000Z');
const TZ = 'America/Sao_Paulo';

/** Expediente diário 12:00–21:00 UTC de 01/08 a 31/12/2026, menos as datas excluídas. */
function dailyWork(exclude: readonly string[] = []) {
  const out: { start: string; end: string }[] = [];
  for (let d = new Date('2026-08-01T00:00:00Z'); d < new Date('2027-01-01T00:00:00Z'); d = new Date(d.getTime() + 86_400_000)) {
    const iso = d.toISOString().slice(0, 10);
    if (!exclude.includes(iso)) out.push({ start: `${iso}T12:00:00.000Z`, end: `${iso}T21:00:00.000Z` });
  }
  return out;
}

interface Seeded {
  readonly tenantId: string;
  readonly seriesId: string;
  readonly deps: MaterializerDeps;
}

async function seed(opts: {
  readonly itemKind?: 'service' | 'combo';
  readonly frequency?: SeriesFrequency;
  readonly excludeWork?: readonly string[];
  readonly state?: 'active' | 'ended';
}): Promise<Seeded> {
  const tenantId = await env.provision();
  const businessId = newId();
  const branchId = newId();
  const itemId = newId();
  const proId = newId();
  const itemKind = opts.itemKind ?? 'service';

  env.state.tenantState = 'active';
  env.state.businessesByTenant.set(tenantId, [
    {
      business_id: businessId,
      state: 'published',
      vertical_code: 'beauty',
      cluster: 'A',
      category: 'Estética',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: TZ, state: 'active' }],
    } as never,
  ]);
  if (itemKind === 'service') {
    env.state.services.set(itemId, {
      service_id: itemId,
      service_version_id: newId(),
      branch_price_version_id: newId(),
      name: 'Corte',
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'fixed',
      price: { amount_cents: 8000n, currency: 'BRL' },
      visibility: 'public',
    } as never);
  } else {
    env.state.combos.set(itemId, {
      combo_version_id: newId(),
      professional_rule: 'same_for_all',
      gap_min: 10,
      steps: [
        { position: 1, service_id: newId(), service_version_id: newId(), duration_min: 30, prep_min: 0, cleanup_min: 0 },
        { position: 2, service_id: newId(), service_version_id: newId(), duration_min: 45, prep_min: 0, cleanup_min: 0 },
      ],
    } as never);
  }
  env.state.eligibleByBranchItem.set(`${branchId}:${itemKind}:${itemId}`, [
    { professional_id: proId, person_id: null, display_name: 'Pro', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
  ]);
  env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, { version: 'v1', intervals: dailyWork(opts.excludeWork) });

  const tenant = env.spaces.tenant(tenantId);
  const seriesId = newId();
  const ruleVersionId = newId();
  const state = opts.state ?? 'active';
  await tenant
    .insertInto('scheduling_series')
    .values({
      series_id: uuidToBin(seriesId),
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      consumer_id: uuidToBin(newId()),
      origin_appointment_id: uuidToBin(newId()),
      payment_mode: 'on_site',
      package_account_id: null,
      card_authorization_ref: null,
      state,
      paused_from: null,
      paused_until: null,
      consecutive_no_shows: 0,
      end_reason: state === 'ended' ? 'consumer_deleted' : null,
      created_by: uuidToBin(newId()),
      created_by_kind: 'consumer',
      created_at: NOW,
      updated_at: NOW,
    })
    .execute();
  await tenant
    .insertInto('scheduling_series_rule_version')
    .values({
      rule_version_id: uuidToBin(ruleVersionId),
      series_id: uuidToBin(seriesId),
      valid_from_sequence: 1,
      item_kind: itemKind,
      item_id: uuidToBin(itemId),
      professional_id: uuidToBin(proId),
      anchor_date: '2026-07-27',
      local_time: '10:00',
      weekday: 1,
      frequency: opts.frequency ?? 'weekly',
      month_position: null,
      ends: 'never',
      end_value: null,
      timezone: TZ,
      created_at: NOW,
    })
    .execute();
  // Ocorrência 1 = agendamento de origem, já no passado.
  await tenant
    .insertInto('scheduling_series_occurrence')
    .values({
      series_id: uuidToBin(seriesId),
      sequence: 1,
      rule_version_id: uuidToBin(ruleVersionId),
      planned_start: new Date('2026-07-27T13:00:00.000Z'),
      state: 'materialized',
      appointment_id: uuidToBin(newId()),
      has_own_time: false,
      conflict_alternatives: null,
      conflict_deadline: null,
      skip_reason: null,
      updated_at: NOW,
    })
    .execute();

  const deps: MaterializerDeps = { tenant, projections: env.spaces.projections, ports: env.ports, getRedis: async () => env.redis, now: () => NOW };
  return { tenantId, seriesId, deps };
}

async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence')
    .selectAll()
    .where('series_id', '=', uuidToBin(s.seriesId))
    .orderBy('sequence')
    .execute();
}

async function seriesAppointments(s: Seeded) {
  return s.deps.tenant.selectFrom('scheduling_appointment').selectAll().where('origin', '=', 'series').execute();
}

describe('materializador de séries (T005; REQ-SER-010/011/012; SC-005)', () => {
  it('rodar 2 vezes (e 3 em paralelo) não duplica e mantém sempre 4 futuras, além do horizonte do negócio', async () => {
    const s = await seed({ frequency: 'every_4_weeks' });
    const input = { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() };

    const first = await materializeSeries(s.deps, input);
    expect(first.materialized).toBe(4);
    const again = await materializeSeries(s.deps, input);
    expect(again).toMatchObject({ materialized: 0, inConflict: 0 });
    await Promise.all([1, 2, 3].map(() => materializeSeries(s.deps, input)));

    const occ = await occurrences(s);
    expect(occ.map((o) => o.sequence)).toEqual([1, 2, 3, 4, 5]);
    const future = occ.filter((o) => o.planned_start.getTime() > NOW.getTime());
    expect(future).toHaveLength(4);
    expect(future.every((o) => o.state === 'materialized' && o.appointment_id)).toBe(true);
    // a cada 4 semanas: a 4ª futura cai 16 semanas depois da âncora, além de qualquer horizonte padrão
    expect(future.at(-1)!.planned_start.toISOString()).toBe('2026-11-16T13:00:00.000Z');

    const appts = await seriesAppointments(s);
    expect(appts).toHaveLength(4);
    expect(new Set(appts.map((a) => binToUuid(a.appointment_id))).size).toBe(4);
    expect(appts.every((a) => a.state === 'CONFIRMADO' && a.origin === 'series')).toBe(true);
    expect(await listSeriesNeedingMaterialization(s.deps.tenant, NOW)).not.toContain(s.seriesId);
  });

  it('ocorrência sem horário livre fica em conflito, não ocupa a agenda e ainda conta nas 4 futuras', async () => {
    const s = await seed({ excludeWork: ['2026-08-10'] });
    const r = await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
    expect(r).toMatchObject({ materialized: 3, inConflict: 1 });

    const occ = await occurrences(s);
    const conflict = occ.find((o) => o.sequence === 3)!; // 2026-08-10
    expect(conflict.state).toBe('in_conflict');
    expect(conflict.appointment_id).toBeNull();
    expect(conflict.conflict_deadline!.toISOString()).toBe('2026-08-09T13:00:00.000Z');
    expect(occ.filter((o) => o.planned_start.getTime() > NOW.getTime())).toHaveLength(4);
    const cells = await s.deps.tenant
      .selectFrom('scheduling_occupancy')
      .select('occupancy_id')
      .where('protected_start', '>=', new Date('2026-08-10T00:00:00Z'))
      .where('protected_start', '<', new Date('2026-08-11T00:00:00Z'))
      .execute();
    expect(cells).toHaveLength(0);
  });

  it('combo reserva todas as etapas de cada ocorrência, ou nenhuma', async () => {
    const s = await seed({ itemKind: 'combo' });
    const r = await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
    expect(r.materialized).toBe(4);
    for (const a of await seriesAppointments(s)) {
      const steps = await s.deps.tenant.selectFrom('scheduling_appointment_step').selectAll().where('appointment_id', '=', a.appointment_id).execute();
      expect(steps).toHaveLength(2);
    }

    // Expediente curto num dia: a 2ª etapa não cabe → nenhuma etapa ocupada nesse dia.
    const c = await seed({ itemKind: 'combo' });
    const proKey = [...env.state.workIntervalsByProBranch.keys()].at(-1)!;
    const entry = env.state.workIntervalsByProBranch.get(proKey)!;
    env.state.workIntervalsByProBranch.set(proKey, {
      version: 'v2',
      intervals: entry.intervals.map((iv) => (iv.start.startsWith('2026-08-10') ? { start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T13:45:00.000Z' } : iv)),
    });
    const rc = await materializeSeries(c.deps, { tenantId: c.tenantId, seriesId: c.seriesId, correlationId: newId() });
    expect(rc).toMatchObject({ materialized: 3, inConflict: 1 });
    const day = await c.deps.tenant
      .selectFrom('scheduling_occupancy')
      .select('occupancy_id')
      .where('protected_start', '>=', new Date('2026-08-10T00:00:00Z'))
      .where('protected_start', '<', new Date('2026-08-11T00:00:00Z'))
      .execute();
    expect(day).toHaveLength(0);
  });

  it('tenant fora do estado ativo e série encerrada (consumidor desativado) não recebem novas ocorrências', async () => {
    const s = await seed({});
    env.state.tenantState = 'suspended';
    const r = await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
    env.state.tenantState = 'active';
    expect(r).toMatchObject({ materialized: 0, skippedReason: 'tenant_inactive' });
    expect(await occurrences(s)).toHaveLength(1);

    const ended = await seed({ state: 'ended' });
    const re = await materializeSeries(ended.deps, { tenantId: ended.tenantId, seriesId: ended.seriesId, correlationId: newId() });
    expect(re).toMatchObject({ materialized: 0, skippedReason: 'not_active' });
    expect(await occurrences(ended)).toHaveLength(1);
  });
});

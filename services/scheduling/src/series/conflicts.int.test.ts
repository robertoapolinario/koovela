import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import type { SeriesFrequency } from '../db.ts';
import { SlotTakenError } from '../http/problem.ts';
import { chooseAlternative } from './choose-alternative.ts';
import { skipExpiredConflicts } from './conflict-deadline.ts';
import { parseAlternatives } from './conflicts.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';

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
  readonly businessId: string;
  readonly branchId: string;
  readonly itemId: string;
  readonly proId: string;
  readonly consumerId: string;
  readonly deps: MaterializerDeps;
}

async function seed(opts: {
  readonly itemKind?: 'service' | 'combo';
  readonly frequency?: SeriesFrequency;
  readonly excludeWork?: readonly string[];
  readonly state?: 'active' | 'ended';
  readonly sameAs?: Seeded | undefined;
}): Promise<Seeded> {
  const tenantId = opts.sameAs?.tenantId ?? (await env.provision());
  const businessId = opts.sameAs?.businessId ?? newId();
  const branchId = opts.sameAs?.branchId ?? newId();
  const itemId = opts.sameAs?.itemId ?? newId();
  const proId = opts.sameAs?.proId ?? newId();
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
  const consumerId = newId();
  const ruleVersionId = newId();
  const state = opts.state ?? 'active';
  await tenant
    .insertInto('scheduling_series')
    .values({
      series_id: uuidToBin(seriesId),
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      consumer_id: uuidToBin(consumerId),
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
  return { tenantId, seriesId, businessId, branchId, itemId, proId, consumerId, deps };
}


async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence')
    .selectAll()
    .where('series_id', '=', uuidToBin(s.seriesId))
    .orderBy('sequence')
    .execute();
}

async function outboxTypes(s: Seeded) {
  const rows = await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute();
  return rows.filter((r) => JSON.stringify(r.payload).includes(s.seriesId)).map((r) => r.event_type);
}

const run = (s: Seeded) => materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const at = (s: Seeded, now: Date): Seeded => ({ ...s, deps: { ...s.deps, now: () => now } });

describe('conflitos das séries (T017; REQ-SER-020/021/022; SC-002, SC-004)', () => {
  it('horário ocupado: a ocorrência fica em conflito com até 3 alternativas, sem ocupar a agenda, e avisa', async () => {
    const a = await seed({});
    expect((await run(a)).materialized).toBe(4);
    const occupiedBefore = await a.deps.tenant.selectFrom('scheduling_occupancy').select('occupancy_id').execute();

    const b = await seed({ sameAs: a });
    expect(await run(b)).toMatchObject({ materialized: 0, inConflict: 4 });

    const occ = (await occurrences(b)).filter((o) => o.sequence > 1);
    expect(occ).toHaveLength(4);
    for (const o of occ) {
      expect(o.state).toBe('in_conflict');
      expect(o.appointment_id).toBeNull();
      expect(o.conflict_deadline!.getTime()).toBe(o.planned_start.getTime() - 24 * 3600_000);
      const alts = parseAlternatives(o.conflict_alternatives);
      expect(alts.length).toBeGreaterThan(0);
      expect(alts.length).toBeLessThanOrEqual(3);
      expect(alts.every((x) => x.start !== o.planned_start.toISOString())).toBe(true);
    }
    // SC-002: nenhuma ocorrência em conflito ocupou a agenda
    const occupiedAfter = await a.deps.tenant.selectFrom('scheduling_occupancy').select('occupancy_id').execute();
    expect(occupiedAfter).toHaveLength(occupiedBefore.length);
    // SC-004: um aviso por ocorrência em conflito, com as alternativas guardadas para a tela
    expect((await outboxTypes(b)).filter((t) => t === 'scheduling.series_occurrence.in_conflict.v1')).toHaveLength(4);
  });

  it('escolher alternativa reserva com a proteção da 008, guarda horário próprio e registra a mudança', async () => {
    const a = await seed({});
    await run(a);
    const b = await seed({ sameAs: a });
    await run(b);
    const target = (await occurrences(b)).find((o) => o.sequence === 2)!;
    const chosenStart = parseAlternatives(target.conflict_alternatives)[0]!.start;

    const view = await chooseAlternative(b.deps, {
      tenantId: b.tenantId,
      seriesId: b.seriesId,
      sequence: 2,
      alternativeIndex: 0,
      actor: { kind: 'consumer', consumerId: b.consumerId },
      correlationId: newId(),
    });
    expect(view.occurrences.find((o) => o.sequence === 2)?.state).toBe('materialized');

    const after = (await occurrences(b)).find((o) => o.sequence === 2)!;
    expect(after.state).toBe('materialized');
    expect(Boolean(after.has_own_time)).toBe(true);
    expect(after.conflict_alternatives).toBeNull();
    const appt = await b.deps.tenant.selectFrom('scheduling_appointment').selectAll().where('appointment_id', '=', after.appointment_id!).executeTakeFirstOrThrow();
    expect(appt.start_at.toISOString()).toBe(new Date(chosenStart).toISOString());
    expect(appt.origin).toBe('series');
    const changes = await b.deps.tenant.selectFrom('scheduling_series_change').selectAll().where('series_id', '=', uuidToBin(b.seriesId)).execute();
    expect(changes.map((c) => c.kind)).toContain('choose_alternative');
    expect(await outboxTypes(b)).toContain('scheduling.series_occurrence.alternative_chosen.v1');

    await expect(
      chooseAlternative(b.deps, { tenantId: b.tenantId, seriesId: b.seriesId, sequence: 2, alternativeIndex: 0, actor: { kind: 'consumer', consumerId: b.consumerId }, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.occurrence_not_in_conflict' });
    // outro consumidor não enxerga a série
    await expect(
      chooseAlternative(b.deps, { tenantId: b.tenantId, seriesId: b.seriesId, sequence: 3, alternativeIndex: 0, actor: { kind: 'consumer', consumerId: newId() }, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.not_found' });
  });

  it('alternativa que ficou ocupada responde slot_taken, não reserva e mantém o conflito', async () => {
    const a = await seed({});
    await run(a);
    const b = await seed({ sameAs: a });
    await run(b);
    const c = await seed({ sameAs: a });
    await run(c);
    // b e c disputam a mesma alternativa da 2ª ocorrência
    const altB = parseAlternatives((await occurrences(b)).find((o) => o.sequence === 2)!.conflict_alternatives)[0]!;
    const altsC = parseAlternatives((await occurrences(c)).find((o) => o.sequence === 2)!.conflict_alternatives);
    const idxC = altsC.findIndex((x) => x.start === altB.start);
    expect(idxC).toBeGreaterThanOrEqual(0);

    await chooseAlternative(b.deps, { tenantId: b.tenantId, seriesId: b.seriesId, sequence: 2, alternativeIndex: 0, actor: { kind: 'consumer', consumerId: b.consumerId }, correlationId: newId() });
    const err = await chooseAlternative(c.deps, {
      tenantId: c.tenantId,
      seriesId: c.seriesId,
      sequence: 2,
      alternativeIndex: idxC,
      actor: { kind: 'consumer', consumerId: c.consumerId },
      correlationId: newId(),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SlotTakenError);
    const stillC = (await occurrences(c)).find((o) => o.sequence === 2)!;
    expect(stillC.state).toBe('in_conflict');
    expect(stillC.appointment_id).toBeNull();
  });

  it('sem escolha até 24 h antes, a ocorrência é pulada sem custo, uma vez só, e a escolha passa a ser recusada', async () => {
    const a = await seed({});
    await run(a);
    const b = await seed({ sameAs: a });
    await run(b);
    const first = (await occurrences(b)).find((o) => o.sequence === 2)!;
    const afterDeadline = new Date(first.conflict_deadline!.getTime() + 60_000);

    expect(await skipExpiredConflicts(b.deps.tenant, { tenantId: b.tenantId, now: afterDeadline })).toBeGreaterThanOrEqual(1);
    expect(await skipExpiredConflicts(b.deps.tenant, { tenantId: b.tenantId, now: afterDeadline })).toBe(0);
    const skipped = (await occurrences(b)).find((o) => o.sequence === 2)!;
    expect(skipped.state).toBe('skipped');
    expect(skipped.skip_reason).toBe('conflict_unresolved');
    expect(skipped.appointment_id).toBeNull();
    expect(await outboxTypes(b)).toContain('scheduling.series_occurrence.skipped.v1');
    // a 3ª ainda está no prazo
    expect((await occurrences(b)).find((o) => o.sequence === 3)!.state).toBe('in_conflict');

    const late = at(b, new Date((await occurrences(b)).find((o) => o.sequence === 3)!.conflict_deadline!.getTime() + 1));
    await expect(
      chooseAlternative(late.deps, { tenantId: b.tenantId, seriesId: b.seriesId, sequence: 3, alternativeIndex: 0, actor: { kind: 'consumer', consumerId: b.consumerId }, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.conflict_deadline_passed' });
  });
});

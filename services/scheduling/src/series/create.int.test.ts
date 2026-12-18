import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { testNoteCrypto } from '../crypto.ts';
import { createManualAppointment } from '../manual/manual.ts';
import { createSeries, type SeriesRuleInput } from './create.ts';
import type { MaterializerDeps } from './materializer.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const NOW = new Date('2026-08-01T10:00:00.000Z');
const TZ = 'America/Sao_Paulo';
const weekly10: SeriesRuleInput = { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' };

interface World {
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly consumerId: string;
  readonly deps: (ports?: Partial<SchedulingPorts>) => MaterializerDeps;
  book(startIso: string): Promise<string>;
}

async function world(): Promise<World> {
  const tenantId = await env.provision();
  const businessId = newId();
  const branchId = newId();
  const serviceId = newId();
  const proId = newId();
  const consumerId = newId();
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
  env.state.services.set(serviceId, {
    service_id: serviceId,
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
  env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
    { professional_id: proId, person_id: null, display_name: 'Pro', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
  ]);
  const intervals: { start: string; end: string }[] = [];
  for (let d = new Date('2026-08-01T00:00:00Z'); d < new Date('2027-03-01T00:00:00Z'); d = new Date(d.getTime() + 86_400_000)) {
    const iso = d.toISOString().slice(0, 10);
    intervals.push({ start: `${iso}T11:00:00.000Z`, end: `${iso}T22:00:00.000Z` });
  }
  env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, { version: 'v1', intervals });

  const tenant = env.spaces.tenant(tenantId);
  const deps = (ports: Partial<SchedulingPorts> = {}): MaterializerDeps => ({
    tenant,
    projections: env.spaces.projections,
    ports: { ...env.ports, ...ports },
    getRedis: async () => env.redis,
    now: () => NOW,
  });
  const book = async (startIso: string): Promise<string> => {
    const appt = await createManualAppointment(
      { tenant, projections: env.spaces.projections, ports: env.ports, noteCrypto: testNoteCrypto(), getRedis: async () => env.redis, now: () => NOW },
      {
        tenantId,
        caller: ownerCaller(tenantId),
        branchId,
        itemKind: 'service',
        itemId: serviceId,
        professionalId: proId,
        startIso,
        consumerId,
        exceedFutureLimit: true,
        correlationId: newId(),
      },
    );
    return appt.appointment_id;
  };
  return { tenantId, businessId, branchId, consumerId, deps, book };
}

const asConsumer = (w: World) => ({ kind: 'consumer' as const, consumerId: w.consumerId });

describe('criar série (T011; REQ-SER-001..005)', () => {
  it('cria a partir do agendamento com 4 ocorrências futuras numeradas e ligadas à série; não mexe no limite de 5 futuros', async () => {
    const w = await world();
    const origin = await w.book('2026-08-10T13:00:00.000Z');
    const tenant = w.deps().tenant;
    const counterBefore = await tenant.selectFrom('scheduling_consumer_future_counter').select('future_count').executeTakeFirstOrThrow();

    const s = await createSeries(w.deps(), { tenantId: w.tenantId, appointmentId: origin, creator: asConsumer(w), rule: weekly10, correlationId: newId() });

    expect(s.state).toBe('active');
    expect(s.occurrences.map((o) => o.sequence)).toEqual([1, 2, 3, 4]);
    expect(s.occurrences.every((o) => o.state === 'materialized' && o.appointment_id)).toBe(true);
    expect(s.occurrences[0]!.appointment_id).toBe(origin);
    expect(s.occurrences.map((o) => o.planned_start)).toEqual([
      '2026-08-10T13:00:00.000Z',
      '2026-08-17T13:00:00.000Z',
      '2026-08-24T13:00:00.000Z',
      '2026-08-31T13:00:00.000Z',
    ]);
    expect(s).toMatchObject({ local_time: '10:00', weekday: 1, timezone: TZ, rule: { frequency: 'weekly', ends: 'after_n', after_n: 10 } });

    const seriesAppts = await tenant.selectFrom('scheduling_appointment').select(['origin', 'origin_ref']).where('origin', '=', 'series').execute();
    expect(seriesAppts).toHaveLength(3);
    expect(seriesAppts.every((a) => a.origin_ref?.startsWith(`series:${s.series_id}:`))).toBe(true);
    const counterAfter = await tenant.selectFrom('scheduling_consumer_future_counter').select('future_count').executeTakeFirstOrThrow();
    expect(counterAfter.future_count).toBe(counterBefore.future_count);

    const change = await tenant.selectFrom('scheduling_series_change').selectAll().where('series_id', '=', uuidToBin(s.series_id)).execute();
    expect(change.map((c) => [c.kind, c.actor_kind])).toEqual([['create', 'consumer']]);
  });

  it('o negócio pode proibir a criação pelo consumidor; a equipe continua podendo (REQ-SER-002)', async () => {
    const w = await world();
    await w.deps().tenant
      .insertInto('scheduling_series_settings')
      .values({ business_id: uuidToBin(w.businessId), consumer_create_allowed: false, no_show_pause_threshold: 2, updated_by: null, updated_at: NOW })
      .execute();
    const origin = await w.book('2026-08-11T13:00:00.000Z');
    await expect(
      createSeries(w.deps(), { tenantId: w.tenantId, appointmentId: origin, creator: asConsumer(w), rule: weekly10, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.consumer_creation_disabled' });

    const s = await createSeries(w.deps(), {
      tenantId: w.tenantId,
      appointmentId: origin,
      creator: { kind: 'staff', caller: ownerCaller(w.tenantId) },
      rule: weekly10,
      correlationId: newId(),
    });
    expect(s.occurrences).toHaveLength(4);
  });

  it('sinal por ocorrência exige a autorização de cobrança recorrente do cartão salvo (REQ-SER-003)', async () => {
    const w = await world();
    const origin = await w.book('2026-08-12T13:00:00.000Z');
    const deposit: SeriesRuleInput = { ...weekly10, payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true };
    const base = { tenantId: w.tenantId, appointmentId: origin, creator: asConsumer(w), correlationId: newId() };

    await expect(createSeries(w.deps(), { ...base, rule: { ...deposit, authorize_auto_charge: false } })).rejects.toMatchObject({
      code: 'series.auto_charge_consent_required',
    });
    const noConsent = { payments: { getRecurringConsent: async () => null } };
    await expect(createSeries(w.deps(noConsent), { ...base, rule: deposit })).rejects.toMatchObject({ code: 'series.auto_charge_consent_required' });
    expect(await w.deps().tenant.selectFrom('scheduling_series').select('series_id').execute()).toHaveLength(0);

    const cardId = newId();
    const consent = { payments: { getRecurringConsent: async () => ({ saved_card_id: cardId, consent_recurring_at: '2026-07-01T00:00:00.000Z' }) } };
    const s = await createSeries(w.deps(consent), { ...base, rule: deposit });
    const row = await w.deps().tenant.selectFrom('scheduling_series').select(['payment_mode', 'card_authorization_ref']).executeTakeFirstOrThrow();
    expect(row).toEqual({ payment_mode: 'deposit_per_occurrence', card_authorization_ref: cardId });
    expect(s.state).toBe('active');
  });

  it('com política que exige sinal, o consumidor não cria série "no local"', async () => {
    const w = await world();
    const origin = await w.book('2026-08-13T13:00:00.000Z');
    const policy = { policy: { getActivePolicyVersion: async () => ({ policy_version_id: newId(), requires_payment: true }) } };
    await expect(
      createSeries(w.deps(policy), { tenantId: w.tenantId, appointmentId: origin, creator: asConsumer(w), rule: weekly10, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.payment_required' });
  });

  it('a 4ª série no mesmo negócio é recusada, assim como duas séries no mesmo horário (REQ-SER-005)', async () => {
    const w = await world();
    const starts = ['2026-08-10T13:00:00.000Z', '2026-08-11T13:00:00.000Z', '2026-08-12T13:00:00.000Z', '2026-08-13T13:00:00.000Z'];
    const origins: string[] = [];
    for (const s of starts) origins.push(await w.book(s));
    const sameSlot = await w.book('2026-08-24T13:00:00.000Z'); // segunda-feira às 10:00, como a 1ª
    const create = (appointmentId: string) =>
      createSeries(w.deps(), { tenantId: w.tenantId, appointmentId, creator: asConsumer(w), rule: { ...weekly10, ends: 'after_n', after_n: 2 }, correlationId: newId() });

    await create(origins[0]!);
    await expect(create(sameSlot)).rejects.toMatchObject({ code: 'series.overlap' });
    await expect(create(origins[0]!)).rejects.toMatchObject({ code: 'series.already_exists' });
    await create(origins[1]!);
    await create(origins[2]!);
    await expect(create(origins[3]!)).rejects.toMatchObject({ code: 'series.limit_reached' });
  });

  it('dois pedidos simultâneos da 4ª série: só um é aceito', async () => {
    const w = await world();
    const starts = ['2026-08-10T13:00:00.000Z', '2026-08-11T13:00:00.000Z', '2026-08-12T13:00:00.000Z', '2026-08-13T13:00:00.000Z'];
    const origins: string[] = [];
    for (const s of starts) origins.push(await w.book(s));
    const create = (appointmentId: string) =>
      createSeries(w.deps(), { tenantId: w.tenantId, appointmentId, creator: asConsumer(w), rule: { ...weekly10, after_n: 2 }, correlationId: newId() });
    await create(origins[0]!);
    await create(origins[1]!);

    const race = await Promise.allSettled([create(origins[2]!), create(origins[3]!)]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = race.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: 'series.limit_reached' });
    const open = await w.deps().tenant.selectFrom('scheduling_series').select('series_id').where('state', '<>', 'ended').execute();
    expect(open).toHaveLength(3);
  });
});

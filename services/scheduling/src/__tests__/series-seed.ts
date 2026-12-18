import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { SeriesFrequency } from '../db.ts';
import type { MaterializerDeps } from '../series/materializer.ts';
import type { SchedulingEnv } from './scheduling-env.ts';

/** Semente das séries para os testes de integração da 013 (US2 e US3). */
export const NOW = new Date('2026-08-01T10:00:00.000Z');
export const TZ = 'America/Sao_Paulo';

/** Expediente diário 12:00–21:00 UTC de 01/08 a 31/12/2026, menos as datas excluídas. */
export function dailyWork(exclude: readonly string[] = []) {
  const out: { start: string; end: string }[] = [];
  for (let d = new Date('2026-08-01T00:00:00Z'); d < new Date('2027-01-01T00:00:00Z'); d = new Date(d.getTime() + 86_400_000)) {
    const iso = d.toISOString().slice(0, 10);
    if (!exclude.includes(iso)) out.push({ start: `${iso}T12:00:00.000Z`, end: `${iso}T21:00:00.000Z` });
  }
  return out;
}

export interface Seeded {
  readonly tenantId: string;
  readonly seriesId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly itemId: string;
  readonly proId: string;
  readonly consumerId: string;
  readonly deps: MaterializerDeps;
}

export async function seed(env: SchedulingEnv, opts: {
  readonly itemKind?: 'service' | 'combo';
  readonly frequency?: SeriesFrequency;
  readonly excludeWork?: readonly string[];
  readonly state?: 'active' | 'ended';
  /** Série com fim depois de N vezes (padrão: sem fim). */
  readonly afterN?: number;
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
      ends: opts.afterN ? 'after_n' : 'never',
      end_value: opts.afterN ? String(opts.afterN) : null,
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



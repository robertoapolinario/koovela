import { fileURLToPath } from 'node:url';
import { applyPending, applyTableGrants, globalMigrationsOf, loadDomainMigrations } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { updateSchedulingSettings } from '../availability/settings.ts';
import type { JoinWaitlistInput, WaitlistDeps } from '../waitlist/entry.ts';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from './scheduling-env.ts';

/** Sábado, 1º de agosto de 2026, 7 h em São Paulo. */
export const NOW = new Date('2026-08-01T10:00:00.000Z');
const TZ = 'America/Sao_Paulo';

/** Ambiente do scheduling com as tabelas globais do domínio em `koovela_platform` (migração 0013). */
export async function startWaitlistEnv(opts: Parameters<typeof startSchedulingEnv>[0] = { withRedis: false }): Promise<SchedulingEnv> {
  const env = await startSchedulingEnv(opts);
  const all = await loadDomainMigrations(fileURLToPath(new URL('../../../', import.meta.url)), 'scheduling');
  await applyPending(env.admin, 'koovela_platform', globalMigrationsOf(all).filter((m) => m.space === 'koovela_platform'));
  await applyTableGrants(env.root, 'koovela_platform', { domains: ['scheduling'], appendOnly: new Set(all.flatMap((m) => m.appendOnly)) });
  return env;
}

export interface WaitlistSeed {
  readonly tenantId: string;
  readonly slug: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly itemId: string;
  readonly proId: string;
  readonly deps: WaitlistDeps;
  join(over?: Partial<JoinWaitlistInput>): JoinWaitlistInput;
}

/** Negócio publicado, com uma filial, um serviço público e uma profissional. */
export async function seedWaitlist(env: SchedulingEnv, tenantId?: string): Promise<WaitlistSeed> {
  const tid = tenantId ?? (await env.provision());
  const [businessId, branchId, itemId, proId] = [newId(), newId(), newId(), newId()];
  const slug = `studio-${businessId.slice(-12)}`;
  env.state.businessesByTenant.set(tid, [
    ...(env.state.businessesByTenant.get(tid) ?? []),
    {
      business_id: businessId,
      name: 'Studio Bela',
      slug,
      state: 'published',
      vertical_code: 'beauty',
      cluster: 'A',
      category: 'Salão',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Pinheiros', timezone: TZ, state: 'active' }],
    },
  ]);
  env.state.services.set(itemId, { service_id: itemId, service_version_id: newId(), name: 'Corte', duration_min: 30, prep_min: 0, cleanup_min: 0, visibility: 'public' });
  env.state.eligibleByBranchItem.set(`${branchId}:service:${itemId}`, [
    { professional_id: proId, person_id: null, display_name: 'Ana Souza', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
  ]);
  return {
    tenantId: tid,
    slug,
    businessId,
    branchId,
    itemId,
    proId,
    deps: { tenant: env.spaces.tenant(tid), platform: env.spaces.platform, ports: env.ports, now: () => NOW },
    join: (over = {}) => ({
      tenantId: tid,
      slug,
      consumerId: newId(),
      branchId,
      itemKind: 'service',
      itemId,
      professionalId: null,
      periodFrom: '2026-08-01',
      periodTo: '2026-08-08',
      dayWindow: null,
      correlationId: newId(),
      ...over,
    }),
  };
}

/** Segunda, 3 de agosto, das 14h às 15h em São Paulo: com a grade de 30 min, dois inícios livres. */
export const FREE_STARTS = ['2026-08-03T17:00:00.000Z', '2026-08-03T17:30:00.000Z'] as const;

/** Abre a agenda da profissional só nesses horários, com preço vigente, para dar para agendar. */
export async function openSchedule(env: SchedulingEnv, s: WaitlistSeed): Promise<void> {
  env.state.branchHours.set(s.branchId, {
    timezone: TZ,
    version: 1,
    weekly: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, intervals: [{ start: '08:00', end: '18:00' }] })),
    exceptions: [],
  });
  env.state.workIntervalsByProBranch.set(`${s.proId}:${s.branchId}`, { version: 'v1', intervals: [{ start: FREE_STARTS[0], end: '2026-08-03T18:00:00.000Z' }] });
  env.state.services.set(s.itemId, { ...env.state.services.get(s.itemId)!, branch_price_version_id: newId(), price_kind: 'fixed', price: { amount_cents: 8000n, currency: 'BRL' } });
  await updateSchedulingSettings({ tenant: s.deps.tenant }, ownerCaller(s.tenantId), { business_id: s.businessId, slot_grid_min: 30 });
}

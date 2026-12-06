import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { SchedulingGlobalDb, SchedulingProjectionsDb, SchedulingTenantDb } from './db.ts';

/**
 * Única porta de acesso ao banco do domínio `scheduling` (`@koovela/platform-tenancy`):
 * `platform` (metadata/outbox), `projections` (`koovela_projections`) e `tenant(tenantId)` (`t_<hex32>`).
 */
export interface SchedulingSpaces {
  readonly platform: Kysely<SchedulingGlobalDb>;
  readonly projections: Kysely<SchedulingProjectionsDb>;
  tenant(tenantId: string): Kysely<SchedulingTenantDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): SchedulingSpaces {
  const r = resolver as Resolver<SchedulingTenantDb>;
  return {
    platform: (resolver as unknown as Resolver<SchedulingGlobalDb>).global('koovela_platform'),
    projections: (resolver as unknown as Resolver<SchedulingProjectionsDb>).global('koovela_projections'),
    tenant: (tenantId) => runWithTenant(tenantId, () => r.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: SchedulingSpaces | undefined;
export function sharedSpaces(): SchedulingSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: 'scheduling' }));
  return shared;
}

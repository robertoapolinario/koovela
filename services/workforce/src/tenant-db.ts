import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { WorkforceGlobalDb, WorkforceTenantDb } from './db.ts';

/**
 * Espaços do `workforce` pela única porta de acesso ao banco (`@koovela/platform-tenancy`):
 * conexão de metadados em `koovela_platform` e schema `t_<hex32>` do tenant para todos os registros.
 */
export interface WorkforceSpaces {
  readonly platform: Kysely<WorkforceGlobalDb>;
  tenant(tenantId: string): Kysely<WorkforceTenantDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): WorkforceSpaces {
  const r = resolver as Resolver<WorkforceTenantDb>;
  return {
    platform: (resolver as unknown as Resolver<WorkforceGlobalDb>).global('koovela_platform'),
    tenant: (tenantId) => runWithTenant(tenantId, () => r.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: WorkforceSpaces | undefined;
export function sharedSpaces(): WorkforceSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: 'workforce' }));
  return shared;
}

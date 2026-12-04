import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { CatalogGlobalDb, CatalogTenantDb } from './db.ts';

/**
 * Espaços do `catalog` pela única porta de acesso ao banco (`@koovela/platform-tenancy`):
 * `koovela_platform` para sugestões globais e o schema `t_<hex32>` do tenant para o catálogo.
 */
export interface CatalogSpaces {
  readonly platform: Kysely<CatalogGlobalDb>;
  tenant(tenantId: string): Kysely<CatalogTenantDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): CatalogSpaces {
  const r = resolver as Resolver<CatalogTenantDb>;
  return {
    platform: (resolver as unknown as Resolver<CatalogGlobalDb>).global('koovela_platform'),
    tenant: (tenantId) => runWithTenant(tenantId, () => r.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: CatalogSpaces | undefined;
export function sharedSpaces(): CatalogSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: 'catalog' }));
  return shared;
}

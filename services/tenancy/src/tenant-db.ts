import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { ProjectionsDb, TenancyDb, TenantSchemaDb } from './db.ts';

/**
 * Espaços do `tenancy` pela única porta de acesso ao banco, o resolvedor de schema (REQ-TEN-040;
 * spec 005): o registro em `koovela_platform`, a projeção em `koovela_projections` e o schema de um
 * tenant, cujo id vem do contexto resolvido na borda ou do evento, nunca do corpo da requisição.
 */
export interface Spaces {
  readonly platform: Kysely<TenancyDb>;
  readonly projections: Kysely<ProjectionsDb>;
  tenant(tenantId: string): Kysely<TenantSchemaDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): Spaces {
  const r = resolver as Resolver<TenantSchemaDb>;
  return {
    platform: (resolver as unknown as Resolver<TenancyDb>).global('koovela_platform'),
    projections: (resolver as unknown as Resolver<ProjectionsDb>).global('koovela_projections'),
    tenant: (tenantId) => runWithTenant(tenantId, () => r.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: Spaces | undefined;
/** Espaços com a credencial do `tenancy` (MYSQL_USER_TENANCY), abertos no primeiro uso. */
export function sharedSpaces(): Spaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: 'tenancy' }));
  return shared;
}

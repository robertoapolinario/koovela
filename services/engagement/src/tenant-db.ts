import { sql, type Kysely } from 'kysely';
import { binToUuid, createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { EngagementGlobalDb, EngagementTenantDb } from './db.ts';
import { DOMAIN } from './domain.ts';

/** Única porta de acesso ao banco do domínio: `global` (`koovela_platform`) e `tenant(id)` (`t_<hex32>`). */
export interface EngagementSpaces {
  readonly global: Kysely<EngagementGlobalDb>;
  tenant(tenantId: string): Kysely<EngagementTenantDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): EngagementSpaces {
  const tenants = resolver as Resolver<EngagementTenantDb>;
  return {
    global: (resolver as unknown as Resolver<EngagementGlobalDb>).global('koovela_platform'),
    tenant: (tenantId) => runWithTenant(tenantId, () => tenants.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: EngagementSpaces | undefined;
export function sharedSpaces(): EngagementSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: DOMAIN }));
  return shared;
}

/** Todos os tenants provisionados, pelos schemas que a credencial do domínio enxerga. */
export async function listTenantIds(db: Kysely<unknown>): Promise<string[]> {
  const { rows } = await sql<{ s: string }>`
    SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA
     WHERE SCHEMA_NAME LIKE 't\\_%' AND CHAR_LENGTH(SCHEMA_NAME) = 34
     ORDER BY SCHEMA_NAME
  `.execute(db);
  return rows.map((r) => binToUuid(Buffer.from(r.s.slice(2), 'hex')));
}

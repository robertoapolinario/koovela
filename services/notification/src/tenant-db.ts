import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';
import type { NotificationGlobalDb, NotificationTenantDb } from './db.ts';
import { DOMAIN } from './domain.ts';

/** Única porta de acesso ao banco do domínio: `global` (`koovela_platform`) e `tenant(id)` (`t_<hex32>`). */
export interface NotificationSpaces {
  readonly global: Kysely<NotificationGlobalDb>;
  tenant(tenantId: string): Kysely<NotificationTenantDb>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): NotificationSpaces {
  const tenants = resolver as Resolver<NotificationTenantDb>;
  return {
    global: (resolver as unknown as Resolver<NotificationGlobalDb>).global('koovela_platform'),
    tenant: (tenantId) => runWithTenant(tenantId, () => tenants.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: NotificationSpaces | undefined;
export function sharedSpaces(): NotificationSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: DOMAIN }));
  return shared;
}

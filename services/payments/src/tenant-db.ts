import type { Kysely } from 'kysely';
import { createTenancyDb, runWithTenant, type TenancyDb as Resolver } from '@koovela/platform-tenancy';

export interface PaymentsSpaces {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platform: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tenant(tenantId: string): Kysely<any>;
  destroy(): Promise<void>;
}

export function spacesFrom(resolver: Resolver<unknown>): PaymentsSpaces {
  return {
    platform: resolver.global('koovela_platform'),
    tenant: (tenantId) => runWithTenant(tenantId, () => resolver.forTenant()),
    destroy: () => resolver.destroy(),
  };
}

let shared: PaymentsSpaces | undefined;
export function sharedSpaces(): PaymentsSpaces {
  shared ??= spacesFrom(createTenancyDb<unknown>({ domain: 'payments' }));
  return shared;
}

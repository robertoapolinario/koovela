import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { stateCacheKey } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { TENANCY_EXCHANGE } from './state-machine.ts';

/**
 * Eventos de ciclo de vida e cache de estado (spec 002, T063; research R6/R9).
 *
 * Cada transição grava o evento `tenancy.tenant.lifecycle` (e `migration_failed`) na outbox, na mesma
 * transação da mudança de estado (`state-machine.ts`, CONST IX). Este consumidor, no `workers`,
 * remove `t:{tenant_id}:state` do Redis a cada evento de estado. O gating (T055) relê o registro na
 * requisição seguinte, em vez de esperar os 30 s do TTL.
 */
export const STATE_EVENT_TYPES = [
  'tenancy.tenant.provisioned.v1',
  'tenancy.tenant.provisioning_failed.v1',
  'tenancy.tenant.suspended.v1',
  'tenancy.tenant.reactivated.v1',
  'tenancy.tenant.archived.v1',
  'tenancy.tenant.migration_failed.v1',
  'tenancy.tenant.restored.v1',
  'tenancy.tenant.purged.v1',
] as const;

export const stateCacheTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'tenancy.state-cache',
  bindings: [...STATE_EVENT_TYPES],
  dlq: 'tenancy.state-cache.dlq',
};

export type Invalidate = (tenantId: string) => Promise<void>;

/** Redis do ambiente (REDIS_URL), aberto na primeira mensagem. */
function redisInvalidator(): Invalidate {
  let client: Promise<{ del(key: string): Promise<unknown> }> | undefined;
  return async (tenantId) => {
    client ??= import('ioredis').then(({ Redis }) => new Redis(loadKeys(['REDIS_URL']).REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 3 }));
    await (await client).del(stateCacheKey(tenantId));
  };
}

export function stateCacheConsumer(invalidate: Invalidate = redisInvalidator()) {
  return {
    topology: stateCacheTopology,
    async handle(_db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      if (!env.tenant_id || !(STATE_EVENT_TYPES as readonly string[]).includes(env.event_type)) return 'ignored';
      await invalidate(env.tenant_id);
      return 'invalidated';
    },
  };
}

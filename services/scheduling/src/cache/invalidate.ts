import { datesBetweenUtc } from '@koovela/domain-time-grid';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import { CATALOG_EXCHANGE, SCHEDULING_EXCHANGE, TENANCY_EXCHANGE, WORKFORCE_EXCHANGE } from '../domain.ts';
import { invalidationLagMs } from '../metrics.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import type { FreeTimeCache } from './free-time-cache.ts';

/**
 * Consumidores idempotentes de invalidação do cache de disponibilidade no `workers` (T046 / REQ-AGD-050/051):
 * - `scheduling.events` (`scheduling.hold.*`, `scheduling.occupation.*`, `scheduling.settings.*`)
 * - `workforce.events` (`workforce.availability.changed.v1`, `workforce.engagement.ended.v1`, `workforce.time_off.decided.v1`)
 * - `tenancy.events` (`tenancy.branch.hours_changed.v1`, `tenancy.branch.updated.v1`)
 * - `catalog.events` (`catalog.*`)
 */
export const schedulingInvalidationTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.cache.invalidate.self',
  bindings: [
    'scheduling.hold.created.v1',
    'scheduling.hold.extended.v1',
    'scheduling.hold.expired.v1',
    'scheduling.hold.released.v1',
    'scheduling.hold.converted.v1',
    'scheduling.occupation.created.v1',
    'scheduling.occupation.released.v1',
    'scheduling.settings.updated.v1',
  ],
  dlq: 'scheduling.cache.invalidate.self.dlq',
};

export const workforceInvalidationTopology: Topology = {
  exchange: WORKFORCE_EXCHANGE,
  queue: 'scheduling.cache.invalidate.workforce',
  bindings: ['workforce.availability.changed.v1', 'workforce.time_off.decided.v1', 'workforce.engagement.ended.v1'],
  dlq: 'scheduling.cache.invalidate.workforce.dlq',
};

export const tenancyInvalidationTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'scheduling.cache.invalidate.tenancy',
  bindings: ['tenancy.branch.hours_changed.v1', 'tenancy.branch.updated.v1', 'tenancy.business.unpublished.v1'],
  dlq: 'scheduling.cache.invalidate.tenancy.dlq',
};

export const catalogInvalidationTopology: Topology = {
  exchange: CATALOG_EXCHANGE,
  queue: 'scheduling.cache.invalidate.catalog',
  bindings: ['catalog.#'],
  dlq: 'scheduling.cache.invalidate.catalog.dlq',
};

async function invalidateEnvelope(cache: FreeTimeCache, env: Envelope): Promise<void> {
  if (!env.tenant_id) return;
  const tenantId = env.tenant_id;
  const d = (env.data ?? {}) as Record<string, unknown>;
  const proId = typeof d.professional_id === 'string' ? d.professional_id : undefined;
  const branchId = typeof d.branch_id === 'string' ? d.branch_id : undefined;
  const startRaw = (d.protected_start ?? d.from ?? d.starts_at) as string | undefined;
  const endRaw = (d.protected_end ?? d.to ?? d.ends_at) as string | undefined;

  if (proId && branchId && startRaw && endRaw) {
    const dates = datesBetweenUtc(new Date(startRaw), new Date(endRaw), 'America/Sao_Paulo');
    if (dates.length > 0) {
      await cache.invalidateDates(tenantId, branchId, proId, dates);
    } else {
      await cache.invalidateTenant(tenantId);
    }
  } else if (branchId && env.event_type.startsWith('tenancy.branch.')) {
    await cache.invalidateBranch(tenantId, branchId);
  } else {
    await cache.invalidateTenant(tenantId);
  }

  const occurred = Date.parse(env.occurred_at);
  if (Number.isFinite(occurred)) {
    invalidationLagMs.record(Math.max(0, Date.now() - occurred), { event_type: env.event_type });
  }
}

function makeConsumer(consumerName: string, topology: Topology, spaces: () => SchedulingSpaces, cache: () => FreeTimeCache) {
  return {
    topology,
    async handle(_globalDb: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const tdb = spaces().tenant(env.tenant_id);
      const inserted = await tdb
        .insertInto('scheduling_inbox')
        .values({ consumer: consumerName, event_id: env.event_id })
        .ignore()
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';
      await invalidateEnvelope(cache(), env);
      return 'applied';
    },
  };
}

export function schedulingInvalidationConsumers(spaces: () => SchedulingSpaces, cache: () => FreeTimeCache) {
  return [
    makeConsumer('scheduling.cache.self', schedulingInvalidationTopology, spaces, cache),
    makeConsumer('scheduling.cache.workforce', workforceInvalidationTopology, spaces, cache),
    makeConsumer('scheduling.cache.tenancy', tenancyInvalidationTopology, spaces, cache),
    makeConsumer('scheduling.cache.catalog', catalogInvalidationTopology, spaces, cache),
  ];
}

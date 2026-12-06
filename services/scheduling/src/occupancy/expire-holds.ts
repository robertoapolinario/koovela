import { newId } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { holdExpiredTotal } from '../metrics.ts';
import { releaseOccupancy } from './release.ts';

/**
 * Job de expiração automática de reservas temporárias (T032 / REQ-AGD-032 / SC-007):
 * roda a cada 30 s no `workers`, garantindo liberação em até 1 minuto do vencimento e publicando
 * `scheduling.hold.expired.v1`.
 */
export async function expireOverdueHolds(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  tenantId: string,
): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const expired = await deps.tenant
    .selectFrom('scheduling_occupancy')
    .select('occupancy_id')
    .where('kind', '=', 'hold')
    .where('released_at', 'is', null)
    .where('parent_occupancy_id', 'is', null)
    .where('expires_at', '<=', now)
    .limit(200)
    .execute();

  let released = 0;
  for (const row of expired) {
    const res = await releaseOccupancy(deps, {
      tenantId,
      occupancyId: binToUuid(row.occupancy_id),
      reason: 'hold_abandoned',
      eventType: 'scheduling.hold.expired.v1',
      correlationId: newId(),
    });
    if (res.released_count > 0) {
      released += 1;
      holdExpiredTotal.add(1, { tenant_id: tenantId });
    }
  }
  return released;
}

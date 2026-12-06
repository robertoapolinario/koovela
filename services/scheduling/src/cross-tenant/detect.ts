import type { Kysely } from 'kysely';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { deletePersonOccupancyIndex, upsertPersonOccupancyAndFindOverlaps } from './index.ts';

/**
 * Detecta sobreposição de ocupações da mesma pessoa entre tenants diferentes (T051 / REQ-AGD-061 / C6):
 * publica `scheduling.cross_tenant_conflict.detected.v1` sem bloquear por padrão.
 */
export async function syncAndDetectCrossTenantConflict(deps: {
  readonly projections: Kysely<SchedulingProjectionsDb>;
  readonly tenantDb: Kysely<SchedulingTenantDb>;
  readonly tenantId: string;
  readonly personId: string | null;
  readonly occupancyId: string;
  readonly protectedStart: Date;
  readonly protectedEnd: Date;
  readonly correlationId: string;
}): Promise<number> {
  if (!deps.personId) return 0;
  const overlaps = await upsertPersonOccupancyAndFindOverlaps(deps.projections, {
    personId: deps.personId,
    tenantId: deps.tenantId,
    occupancyId: deps.occupancyId,
    protectedStart: deps.protectedStart,
    protectedEnd: deps.protectedEnd,
  });

  for (const ov of overlaps) {
    await enqueueSchedulingEvent(
      deps.tenantDb,
      'scheduling.cross_tenant_conflict.detected.v1',
      {
        person_id: deps.personId,
        tenants: [
          { tenant_id: deps.tenantId, occupancy_id: deps.occupancyId },
          { tenant_id: ov.otherTenantId, occupancy_id: ov.otherOccupancyId },
        ],
        overlap_start: ov.overlapStart.toISOString(),
        overlap_end: ov.overlapEnd.toISOString(),
      },
      {
        tenantId: deps.tenantId,
        actorType: 'system',
        actorId: 'cross-tenant-detector',
        correlationId: deps.correlationId,
      },
    );
  }

  return overlaps.length;
}

export { deletePersonOccupancyIndex };

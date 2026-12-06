import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingProjectionsDb } from '../db.ts';

export interface CrossTenantOverlap {
  readonly otherTenantId: string;
  readonly otherOccupancyId: string;
  readonly overlapStart: Date;
  readonly overlapEnd: Date;
}

/**
 * Índice global por pessoa (`koovela_projections.scheduling_person_occupancy_index`, T051).
 * Contém apenas identificadores e janelas protegidas (zero PII), nunca exposto em tela.
 */
export async function upsertPersonOccupancyAndFindOverlaps(
  projections: Kysely<SchedulingProjectionsDb>,
  entry: {
    readonly personId: string;
    readonly tenantId: string;
    readonly occupancyId: string;
    readonly protectedStart: Date;
    readonly protectedEnd: Date;
  },
): Promise<CrossTenantOverlap[]> {
  const personBin = uuidToBin(entry.personId);
  const tenantBin = uuidToBin(entry.tenantId);
  const occBin = uuidToBin(entry.occupancyId);

  const existing = await projections
    .selectFrom('scheduling_person_occupancy_index')
    .select('occupancy_id')
    .where('person_id', '=', personBin)
    .where('tenant_id', '=', tenantBin)
    .where('occupancy_id', '=', occBin)
    .executeTakeFirst();

  if (existing) {
    await projections
      .updateTable('scheduling_person_occupancy_index')
      .set({ protected_start: entry.protectedStart, protected_end: entry.protectedEnd })
      .where('person_id', '=', personBin)
      .where('tenant_id', '=', tenantBin)
      .where('occupancy_id', '=', occBin)
      .execute();
  } else {
    await projections
      .insertInto('scheduling_person_occupancy_index')
      .values({
        person_id: personBin,
        tenant_id: tenantBin,
        occupancy_id: occBin,
        protected_start: entry.protectedStart,
        protected_end: entry.protectedEnd,
      })
      .execute();
  }

  const overlaps = await projections
    .selectFrom('scheduling_person_occupancy_index')
    .select(['tenant_id', 'occupancy_id', 'protected_start', 'protected_end'])
    .where('person_id', '=', personBin)
    .where('tenant_id', '<>', tenantBin)
    .where('protected_end', '>', entry.protectedStart)
    .where('protected_start', '<', entry.protectedEnd)
    .execute();

  return overlaps.map((r) => ({
    otherTenantId: binToUuid(r.tenant_id),
    otherOccupancyId: binToUuid(r.occupancy_id),
    overlapStart: new Date(Math.max(entry.protectedStart.getTime(), new Date(r.protected_start).getTime())),
    overlapEnd: new Date(Math.min(entry.protectedEnd.getTime(), new Date(r.protected_end).getTime())),
  }));
}

export async function deletePersonOccupancyIndex(
  projections: Kysely<SchedulingProjectionsDb>,
  tenantId: string,
  occupancyIds: readonly string[],
): Promise<void> {
  if (occupancyIds.length === 0) return;
  await projections
    .deleteFrom('scheduling_person_occupancy_index')
    .where('tenant_id', '=', uuidToBin(tenantId))
    .where(
      'occupancy_id',
      'in',
      occupancyIds.map(uuidToBin),
    )
    .execute();
}

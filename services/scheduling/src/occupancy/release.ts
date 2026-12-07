import { datesBetweenUtc } from '@koovela/domain-time-grid';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import { notFound } from '../context.ts';
import { deletePersonOccupancyIndex } from '../cross-tenant/index.ts';
import type { SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent, type SchedulingEventType } from '../events.ts';

export interface ReleaseResult {
  readonly occupancy_id: string;
  readonly released_at: string;
  readonly released_count: number;
}

/**
 * Libera uma ocupação (e todas as etapas filhas se for combo) removendo explicitamente todas as
 * células de `scheduling_occupancy_cell` e `scheduling_resource_cell` na mesma transação (T024; REQ-AGD-035).
 */
export async function releaseOccupancy(
  deps: {
    readonly tenant: Kysely<SchedulingTenantDb>;
    readonly trx?: Transaction<SchedulingTenantDb> | undefined;
    readonly projections?: Kysely<SchedulingProjectionsDb> | undefined;
    readonly cache?: FreeTimeCache | undefined;
    readonly now?: (() => Date) | undefined;
  },
  input: {
    readonly tenantId: string;
    readonly occupancyId: string;
    readonly reason: string;
    readonly eventType?: SchedulingEventType | undefined;
    readonly correlationId: string;
  },
): Promise<ReleaseResult> {
  if (!/^[0-9a-f-]{36}$/i.test(input.occupancyId)) throw notFound();
  const now = deps.now?.() ?? new Date();
  const rootBin = uuidToBin(input.occupancyId);

  const run = async (trx: Transaction<SchedulingTenantDb>) => {
    const root = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('occupancy_id', '=', rootBin)
      .forUpdate()
      .executeTakeFirst();

    if (!root) throw notFound();

    // Se já foi liberada antes, idempotente
    if (root.released_at !== null) {
      return {
        alreadyReleased: true,
        releasedAt: new Date(root.released_at),
        releasedIds: [] as string[],
        rows: [root],
      };
    }

    const children = await trx
      .selectFrom('scheduling_occupancy')
      .selectAll()
      .where('parent_occupancy_id', '=', rootBin)
      .forUpdate()
      .execute();

    const allRows = [root, ...children];
    const allBins = allRows.map((r) => r.occupancy_id);
    const allIds = allRows.map((r) => binToUuid(r.occupancy_id));

    await trx
      .updateTable('scheduling_occupancy')
      .set({ released_at: now, release_reason: input.reason })
      .where('occupancy_id', 'in', allBins)
      .execute();

    await trx.deleteFrom('scheduling_occupancy_cell').where('occupancy_id', 'in', allBins).execute();
    await trx.deleteFrom('scheduling_resource_cell').where('occupancy_id', 'in', allBins).execute();

    if (root.kind === 'hold' && root.consumer_id) {
      await trx
        .updateTable('scheduling_consumer_hold_counter')
        .set((eb) => ({ active_holds: eb('active_holds', '-', 1), updated_at: now }))
        .where('business_id', '=', root.business_id)
        .where('consumer_id', '=', root.consumer_id)
        .where('active_holds', '>', 0)
        .execute();
    }

    const evType: SchedulingEventType =
      input.eventType ?? (root.kind === 'hold' ? 'scheduling.hold.released.v1' : 'scheduling.occupation.released.v1');

    await enqueueSchedulingEvent(
      trx,
      evType,
      {
        occupancy_id: input.occupancyId,
        parent_occupancy_id: null,
        professional_id: binToUuid(root.professional_id),
        person_id: root.person_id ? binToUuid(root.person_id) : null,
        branch_id: binToUuid(root.branch_id),
        resource_id: root.resource_id ? binToUuid(root.resource_id) : null,
        protected_start: new Date(root.protected_start).toISOString(),
        protected_end: new Date(root.protected_end).toISOString(),
        origin: root.origin,
        appointment_id: root.appointment_id ? binToUuid(root.appointment_id) : null,
        reason: input.reason,
      },
      { tenantId: input.tenantId, actorType: 'system', actorId: 'scheduling-engine', correlationId: input.correlationId },
    );

    await enqueueSchedulingEvent(
      trx,
      'scheduling.availability.invalidated.v1',
      {
        professional_id: binToUuid(root.professional_id),
        branch_id: binToUuid(root.branch_id),
        from: new Date(root.protected_start).toISOString(),
        to: new Date(root.protected_end).toISOString(),
      },
      { tenantId: input.tenantId, actorType: 'system', actorId: 'scheduling-engine', correlationId: input.correlationId },
    );

    return {
      alreadyReleased: false,
      releasedAt: now,
      releasedIds: allIds,
      rows: allRows,
    };
  };
  const txResult = deps.trx ? await run(deps.trx) : await deps.tenant.transaction().execute(run);

  if (!txResult.alreadyReleased) {
    if (deps.projections) {
      await deletePersonOccupancyIndex(deps.projections, input.tenantId, txResult.releasedIds).catch(() => undefined);
    }
    if (deps.cache) {
      for (const r of txResult.rows) {
        const dates = datesBetweenUtc(new Date(r.protected_start), new Date(r.protected_end), 'America/Sao_Paulo');
        await deps.cache.invalidateDates(input.tenantId, binToUuid(r.branch_id), binToUuid(r.professional_id), dates);
      }
    }
  }

  return {
    occupancy_id: input.occupancyId,
    released_at: txResult.releasedAt.toISOString(),
    released_count: txResult.alreadyReleased ? 0 : txResult.releasedIds.length,
  };
}

import {
  dropReleasedOccupancyPartitions,
  ensureFutureOccupancyPartitions,
} from '@koovela/migrations';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

/**
 * Manutenção mensal de partições de `scheduling_occupancy_cell` e limpeza diária de células órfãs
 * (T055; data-model.md):
 * - Criação/remoção de partições exige conexão com privilégio de DDL (`migrator`/admin) e roda
 *   exclusivamente pelo CLI do migrador (`@koovela/migrations` `partitions-cli.ts`).
 * - Verificação/correção de células órfãs roda com o privilégio DML normal do serviço.
 */
export async function ensureFuturePartitions(
  ddlDb: Kysely<unknown>,
  schemaName: string,
  monthsAhead = 15,
  now: Date = new Date(),
): Promise<string[]> {
  return ensureFutureOccupancyPartitions(ddlDb, schemaName, monthsAhead, now);
}

export async function dropReleasedOldPartitions(
  ddlDb: Kysely<unknown>,
  _tenantDb: Kysely<SchedulingTenantDb>,
  schemaName: string,
  olderThanExclusive: Date,
): Promise<string[]> {
  return dropReleasedOccupancyPartitions(ddlDb, schemaName, olderThanExclusive);
}

export interface OrphanRepairResult {
  readonly orphanProfCellsRemoved: number;
  readonly orphanResourceCellsRemoved: number;
}

/** Verifica e remove células órfãs (sem ocupação ou pertencentes a ocupação já liberada) em scheduling_occupancy_cell e scheduling_resource_cell. */
export async function checkAndRepairOrphanCells(tenantDb: Kysely<SchedulingTenantDb>): Promise<OrphanRepairResult> {
  return tenantDb.transaction().execute(async (trx) => {
    const orphanProfRows = await trx
      .selectFrom('scheduling_occupancy_cell as c')
      .leftJoin('scheduling_occupancy as o', 'o.occupancy_id', 'c.occupancy_id')
      .select(['c.professional_id', 'c.cell_start'])
      .where((eb) => eb.or([eb('o.occupancy_id', 'is', null), eb('o.released_at', 'is not', null)]))
      .execute();

    for (const r of orphanProfRows) {
      await trx
        .deleteFrom('scheduling_occupancy_cell')
        .where('professional_id', '=', r.professional_id)
        .where('cell_start', '=', r.cell_start)
        .execute();
    }

    const orphanResRows = await trx
      .selectFrom('scheduling_resource_cell as rc')
      .leftJoin('scheduling_occupancy as o', 'o.occupancy_id', 'rc.occupancy_id')
      .select(['rc.resource_id', 'rc.cell_start'])
      .where((eb) => eb.or([eb('o.occupancy_id', 'is', null), eb('o.released_at', 'is not', null)]))
      .execute();

    for (const r of orphanResRows) {
      await trx
        .deleteFrom('scheduling_resource_cell')
        .where('resource_id', '=', r.resource_id)
        .where('cell_start', '=', r.cell_start)
        .execute();
    }

    return {
      orphanProfCellsRemoved: orphanProfRows.length,
      orphanResourceCellsRemoved: orphanResRows.length,
    };
  });
}

import { sql, type Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';

/**
 * Manutenção mensal de partições de `scheduling_occupancy_cell` e limpeza diária de células órfãs
 * (T055; data-model.md):
 * - Criação/remoção de partições exige conexão com privilégio de DDL (`migrator`/admin).
 * - Verificação/correção de células órfãs roda com o privilégio DML normal do serviço.
 */
export async function ensureFuturePartitions(
  ddlDb: Kysely<unknown>,
  schemaName: string,
  monthsAhead = 15,
  now: Date = new Date(),
): Promise<string[]> {
  const existing = await sql<{ name: string | null; descVal: string | null }>`
    SELECT PARTITION_NAME AS name, PARTITION_DESCRIPTION AS descVal
    FROM information_schema.PARTITIONS
    WHERE TABLE_SCHEMA = ${schemaName}
      AND TABLE_NAME = 'scheduling_occupancy_cell'
      AND PARTITION_NAME IS NOT NULL
    ORDER BY PARTITION_ORDINAL_POSITION
  `.execute(ddlDb);

  const existingNames = new Set(existing.rows.map((r) => r.name).filter((n): n is string => Boolean(n)));
  let maxBound = existing.rows.reduce((max, r) => {
    const val = Number(r.descVal ?? 0);
    return Number.isFinite(val) && val > max ? val : max;
  }, 0);

  const targetDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + monthsAhead, 1));
  const targetBound = (targetDate.getUTCMonth() === 11 ? targetDate.getUTCFullYear() + 1 : targetDate.getUTCFullYear()) * 100 + (targetDate.getUTCMonth() === 11 ? 1 : targetDate.getUTCMonth() + 2);

  if (maxBound === 0) {
    maxBound = now.getUTCFullYear() * 100 + (now.getUTCMonth() + 1);
  }

  const created: string[] = [];
  // Avança mês a mês até cobrir `now + monthsAhead`
  let cursorBound = maxBound;
  while (cursorBound < targetBound) {
    const y = Math.floor(cursorBound / 100);
    const m = cursorBound % 100;
    const pName = `p${y}${String(m).padStart(2, '0')}`;
    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;
    const nextBound = nextY * 100 + nextM;
    if (!existingNames.has(pName)) {
      await sql
        .raw(
          `ALTER TABLE \`${schemaName.replace(/`/g, '``')}\`.\`scheduling_occupancy_cell\` ADD PARTITION (PARTITION \`${pName}\` VALUES LESS THAN (${nextBound}))`,
        )
        .execute(ddlDb);
      created.push(pName);
    }
    cursorBound = nextBound;
  }
  return created;
}

export async function dropReleasedOldPartitions(
  ddlDb: Kysely<unknown>,
  tenantDb: Kysely<SchedulingTenantDb>,
  schemaName: string,
  olderThanExclusive: Date,
): Promise<string[]> {
  const cutoffYear = olderThanExclusive.getUTCFullYear();
  const cutoffMonth = olderThanExclusive.getUTCMonth() + 1;
  const cutoffBound = cutoffYear * 100 + cutoffMonth;

  const existing = await sql<{ name: string | null; descVal: string | null }>`
    SELECT PARTITION_NAME AS name, PARTITION_DESCRIPTION AS descVal
    FROM information_schema.PARTITIONS
    WHERE TABLE_SCHEMA = ${schemaName}
      AND TABLE_NAME = 'scheduling_occupancy_cell'
      AND PARTITION_NAME IS NOT NULL
    ORDER BY PARTITION_ORDINAL_POSITION
  `.execute(ddlDb);

  const dropped: string[] = [];
  for (const row of existing.rows) {
    if (!row.name || !row.descVal || row.descVal === 'MAXVALUE') continue;
    const bound = Number(row.descVal);
    if (!Number.isFinite(bound) || bound > cutoffBound) continue;

    // Só remove a partição se nenhuma célula dela estiver associada a uma ocupação não liberada
    const pEndY = Math.floor(bound / 100);
    const pEndM = bound % 100;
    const pStartM = pEndM === 1 ? 12 : pEndM - 1;
    const pStartY = pEndM === 1 ? pEndY - 1 : pEndY;
    const startUtc = new Date(Date.UTC(pStartY, pStartM - 1, 1));
    const endUtc = new Date(Date.UTC(pEndY, pEndM - 1, 1));

    const unreleased = await tenantDb
      .selectFrom('scheduling_occupancy_cell as c')
      .innerJoin('scheduling_occupancy as o', 'o.occupancy_id', 'c.occupancy_id')
      .select('c.occupancy_id')
      .where('c.cell_start', '>=', startUtc)
      .where('c.cell_start', '<', endUtc)
      .where('o.released_at', 'is', null)
      .limit(1)
      .executeTakeFirst();

    if (unreleased) continue;

    await sql
      .raw(`ALTER TABLE \`${schemaName.replace(/`/g, '``')}\`.\`scheduling_occupancy_cell\` DROP PARTITION \`${row.name.replace(/`/g, '``')}\``)
      .execute(ddlDb);
    dropped.push(row.name);
  }
  return dropped;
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

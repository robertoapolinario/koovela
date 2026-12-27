import { sql, type Kysely } from 'kysely';

const quoteIdent = (name: string): string => `\`${name.replace(/`/g, '``')}\``;

/**
 * Garante partições mensais futuras em `<schema>.scheduling_occupancy_cell` (spec 008, T055).
 * Exige conexão com privilégio de DDL (migrador); nunca é chamado pelo usuário do serviço.
 */
export async function ensureFutureOccupancyPartitions(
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
  const targetBound =
    (targetDate.getUTCMonth() === 11 ? targetDate.getUTCFullYear() + 1 : targetDate.getUTCFullYear()) * 100 +
    (targetDate.getUTCMonth() === 11 ? 1 : targetDate.getUTCMonth() + 2);

  if (maxBound === 0) {
    maxBound = now.getUTCFullYear() * 100 + (now.getUTCMonth() + 1);
  }

  const created: string[] = [];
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
          `ALTER TABLE ${quoteIdent(schemaName)}.\`scheduling_occupancy_cell\` ADD PARTITION (PARTITION ${quoteIdent(pName)} VALUES LESS THAN (${nextBound}))`,
        )
        .execute(ddlDb);
      created.push(pName);
    }
    cursorBound = nextBound;
  }
  return created;
}

/**
 * Remove partições mensais antigas de `<schema>.scheduling_occupancy_cell` somente quando não há
 * nenhuma ocupação não liberada naquela janela (spec 008, T055).
 * Exige conexão com privilégio de DDL (migrador).
 */
export async function dropReleasedOccupancyPartitions(
  ddlDb: Kysely<unknown>,
  schemaName: string,
  olderThanExclusive: Date,
): Promise<string[]> {
  const cutoffBound = olderThanExclusive.getUTCFullYear() * 100 + (olderThanExclusive.getUTCMonth() + 1);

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

    const pEndY = Math.floor(bound / 100);
    const pEndM = bound % 100;
    const pStartM = pEndM === 1 ? 12 : pEndM - 1;
    const pStartY = pEndM === 1 ? pEndY - 1 : pEndY;
    const startUtc = new Date(Date.UTC(pStartY, pStartM - 1, 1));
    const endUtc = new Date(Date.UTC(pEndY, pEndM - 1, 1));

    const unreleased = await sql<{ occupancy_id: Buffer }>`
      SELECT c.occupancy_id
      FROM ${sql.raw(quoteIdent(schemaName))}.scheduling_occupancy_cell AS c
      INNER JOIN ${sql.raw(quoteIdent(schemaName))}.scheduling_occupancy AS o
        ON o.occupancy_id = c.occupancy_id
      WHERE c.cell_start >= ${startUtc}
        AND c.cell_start < ${endUtc}
        AND o.released_at IS NULL
      LIMIT 1
    `.execute(ddlDb);

    if (unreleased.rows.length > 0) continue;

    await sql
      .raw(`ALTER TABLE ${quoteIdent(schemaName)}.\`scheduling_occupancy_cell\` DROP PARTITION ${quoteIdent(row.name)}`)
      .execute(ddlDb);
    dropped.push(row.name);
  }
  return dropped;
}

export interface PartitionMaintenanceReport {
  readonly schema: string;
  readonly created: readonly string[];
  readonly dropped: readonly string[];
}

/**
 * Executa a manutenção mensal de partições para todos os schemas de tenant `t_*` que possuem
 * `scheduling_occupancy_cell`, usando a credencial do migrador.
 */
export async function maintainOccupancyPartitions(
  ddlDb: Kysely<unknown>,
  opts: {
    readonly monthsAhead?: number | undefined;
    readonly retainMonths?: number | undefined;
    readonly now?: Date | undefined;
  } = {},
): Promise<PartitionMaintenanceReport[]> {
  const now = opts.now ?? new Date();
  const monthsAhead = opts.monthsAhead ?? 15;
  const retainMonths = opts.retainMonths ?? 3;
  const olderThanExclusive = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - retainMonths, 1));

  const schemas = await sql<{ schema_name: string }>`
    SELECT TABLE_SCHEMA AS schema_name
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA LIKE 't\\_%'
      AND TABLE_NAME = 'scheduling_occupancy_cell'
    ORDER BY TABLE_SCHEMA
  `.execute(ddlDb);

  const reports: PartitionMaintenanceReport[] = [];
  for (const row of schemas.rows) {
    const created = await ensureFutureOccupancyPartitions(ddlDb, row.schema_name, monthsAhead, now);
    const dropped = await dropReleasedOccupancyPartitions(ddlDb, row.schema_name, olderThanExclusive);
    reports.push({ schema: row.schema_name, created, dropped });
  }
  return reports;
}

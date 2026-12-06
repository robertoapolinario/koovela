import { sql, type Kysely } from 'kysely';

/**
 * Migração global em `koovela_projections` (T051; data-model.md; research R9):
 * Índice cruzado de ocupações por pessoa entre tenants (`scheduling_person_occupancy_index`),
 * usado apenas para detecção assíncrona de conflito entre negócios (C6), sem bloqueio padrão e sem PII.
 */
export const phase = 'expand';
export const space = 'koovela_projections';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_person_occupancy_index')
    .addColumn('person_id', id, (c) => c.notNull())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('occupancy_id', id, (c) => c.notNull())
    .addColumn('protected_start', dt, (c) => c.notNull())
    .addColumn('protected_end', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('sched_person_occ_pk', ['person_id', 'tenant_id', 'occupancy_id'])
    .addCheckConstraint('sched_person_occ_win_ck', sql`protected_start < protected_end`)
    .execute();
  await db.schema
    .createIndex('sched_person_occ_win_idx')
    .on('scheduling_person_occupancy_index')
    .columns(['person_id', 'protected_start', 'protected_end'])
    .execute();
  await db.schema
    .createIndex('sched_person_occ_tenant_idx')
    .on('scheduling_person_occupancy_index')
    .columns(['tenant_id', 'occupancy_id'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_person_occupancy_index').ifExists().execute();
}

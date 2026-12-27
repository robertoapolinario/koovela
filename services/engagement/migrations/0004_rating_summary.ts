import { type Kysely, sql } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

/** Nota e contagem para a vitrine (specs 016 e 024): sem texto nem autor, só de negócio que mostra as avaliações. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_rating_summary')
    .addColumn('scope', 'varchar(16)', (c) => c.notNull())
    .addColumn('scope_id', 'binary(16)', (c) => c.notNull())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull())
    // Nula com menos de 5 avaliações (REQ-AVA-013).
    .addColumn('average_x10', 'smallint')
    .addColumn('count_12m', 'integer', (c) => c.notNull())
    .addColumn('updated_at', sql`datetime(6)`, (c) => c.notNull())
    .addPrimaryKeyConstraint('pk_ers', ['scope', 'scope_id'])
    .execute();
  await db.schema.createIndex('ix_ers_tenant').on('engagement_rating_summary').column('tenant_id').execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_rating_summary').ifExists().execute();
}

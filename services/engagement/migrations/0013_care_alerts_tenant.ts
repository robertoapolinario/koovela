import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/**
 * Tabelas de alertas de cuidado cifrados no schema do tenant (spec 020 US3, T021..T023).
 * Nenhum índice FULLTEXT existe ou deve existir nestas tabelas.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_care_alert_key')
    .addColumn('key_ref', id, (c) => c.primaryKey())
    .addColumn('wrapped_dek', 'varchar(255)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('engagement_care_alert')
    .addColumn('alert_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('body', 'varchar(512)', (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('key_ref', id, (c) => c.notNull())
    .addColumn('deactivated_by', id)
    .addColumn('deactivated_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('engagement_care_alert_state_ck', sql`state IN ('active', 'deactivated')`)
    .execute();
  await db.schema
    .createIndex('ix_eca_biz_consumer_state')
    .on('engagement_care_alert')
    .columns(['business_id', 'consumer_id', 'state'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_care_alert').execute();
  await db.schema.dropTable('engagement_care_alert_key').execute();
}

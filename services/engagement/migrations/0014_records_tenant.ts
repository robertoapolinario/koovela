import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/**
 * Tabelas de ficha do consumidor (`engagement_records_profile` e `engagement_records_summary`)
 * no schema do tenant (spec 020 US5/US6, T006/T031/T036).
 * Nenhum índice FULLTEXT e nenhum texto de anotação/alerta aqui.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_records_profile')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('display_name', 'varchar(200)')
    .addColumn('display_name_norm', 'varchar(200)')
    .addColumn('phone_masked', 'varchar(32)')
    .addColumn('phone_hash', 'char(64)')
    .addColumn('preferred_name', 'varchar(120)')
    .addColumn('preferred_professional_id', id)
    .addColumn('operational_note', 'varchar(500)')
    .addColumn('tags', 'json')
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('pk_erp', ['business_id', 'consumer_id'])
    .execute();
  await db.schema
    .createIndex('ix_erp_biz_name')
    .on('engagement_records_profile')
    .columns(['business_id', 'display_name_norm'])
    .execute();
  await db.schema
    .createIndex('ix_erp_biz_phone_hash')
    .on('engagement_records_profile')
    .columns(['business_id', 'phone_hash'])
    .execute();

  await db.schema
    .createTable('engagement_records_summary')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('last_visit_at', dt)
    .addColumn('last_visit_any_branch_at', dt)
    .addColumn('visits_12m', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('spend_12m_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('no_shows_12m', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('active_series', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('package_balances', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('reviews_count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('has_active_alert', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('pk_ers', ['business_id', 'branch_id', 'consumer_id'])
    .execute();
  await db.schema
    .createIndex('ix_ers_biz_branch_visit')
    .on('engagement_records_summary')
    .columns(['business_id', 'branch_id', 'last_visit_at'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_records_summary').execute();
  await db.schema.dropTable('engagement_records_profile').execute();
}

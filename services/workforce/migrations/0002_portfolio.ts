import { sql, type Kysely } from 'kysely';

export const phase = 'expand';

const dt = sql`datetime(6)`;
const bin16 = sql`binary(16)`;

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('workforce_portfolio_photo')
    .ifNotExists()
    .addColumn('photo_id', bin16, (c) => c.primaryKey())
    .addColumn('professional_id', bin16, (c) => c.notNull())
    .addColumn('media_id', bin16, (c) => c.notNull())
    .addColumn('url', 'varchar(512)', (c) => c.notNull())
    .addColumn('caption', 'varchar(140)')
    .addColumn('consent_text_version', 'varchar(32)', (c) => c.notNull())
    .addColumn('consented_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull().defaultTo('pending'))
    .addColumn('decided_by', bin16)
    .addColumn('decided_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('wf_port_state_ck', sql`state IN ('pending','approved','rejected')`)
    .execute();

  await db.schema
    .createIndex('wf_port_pro_state_idx')
    .on('workforce_portfolio_photo')
    .columns(['professional_id', 'state', 'created_at'])
    .execute();

  await db.schema
    .createTable('workforce_portfolio_settings')
    .ifNotExists()
    .addColumn('business_id', bin16, (c) => c.primaryKey())
    .addColumn('require_approval', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('updated_by', bin16)
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('workforce_portfolio_settings').ifExists().execute();
  await db.schema.dropTable('workforce_portfolio_photo').ifExists().execute();
}

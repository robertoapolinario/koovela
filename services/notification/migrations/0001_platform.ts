import { type Kysely, sql } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('koovela_platform.notification_type')
    .ifNotExists()
    .addColumn('code', 'varchar(128)', (c) => c.primaryKey())
    .addColumn('group', 'varchar(32)', (c) => c.notNull())
    .addColumn('recipients', 'json', (c) => c.notNull())
    .addColumn('urgent', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('allowed_channels', 'json', (c) => c.notNull())
    .addColumn('active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('koovela_platform.notification_template_version')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('code', 'varchar(128)', (c) =>
      c.notNull().references('koovela_platform.notification_type.code'),
    )
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('locale', 'varchar(16)', (c) => c.notNull().defaultTo('pt-BR'))
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('subject', 'text')
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('variables', 'json', (c) => c.notNull())
    .addColumn('valid_from', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('created_by', 'varchar(128)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('uq_ntv_code_channel_locale_version', [
      'code',
      'channel',
      'locale',
      'version',
    ])
    .execute();

  await db.schema
    .createTable('koovela_platform.notification_channel_policy')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('version', 'integer', (c) => c.notNull().unique())
    .addColumn('order', 'json', (c) => c.notNull())
    .addColumn('active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_by', 'varchar(128)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('koovela_platform.notification_limit')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('scope', 'varchar(32)', (c) => c.notNull())
    .addColumn('scope_id', 'varchar(128)')
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('daily_limit', 'integer', (c) => c.notNull())
    .addColumn('monthly_limit', 'integer', (c) => c.notNull())
    .addColumn('updated_by', 'varchar(128)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('koovela_platform.notification_limit').ifExists().execute();
  await db.schema.dropTable('koovela_platform.notification_channel_policy').ifExists().execute();
  await db.schema.dropTable('koovela_platform.notification_template_version').ifExists().execute();
  await db.schema.dropTable('koovela_platform.notification_type').ifExists().execute();
}

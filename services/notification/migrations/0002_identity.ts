import { type Kysely, sql } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_identity';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('koovela_identity.notification_preference')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('group', 'varchar(32)', (c) => c.notNull())
    .addColumn('channels', 'json', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('uq_np_consumer_group', ['consumer_id', 'group'])
    .execute();

  await db.schema
    .createTable('koovela_identity.notification_destination')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('token_or_endpoint', 'varchar(512)', (c) => c.notNull())
    .addColumn('metadata', 'json', (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull().defaultTo('active'))
    .addColumn('suspend_reason', 'text')
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('uq_nd_consumer_channel_token', [
      'consumer_id',
      'channel',
      'token_or_endpoint',
    ])
    .execute();

  await db.schema
    .createTable('koovela_identity.notification_inbox_item')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('tenant_id', id)
    .addColumn('type_code', 'varchar(128)', (c) => c.notNull())
    .addColumn('title', 'varchar(255)', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('manage_url', 'varchar(512)')
    .addColumn('read_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('koovela_identity.notification_unsubscribe')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('tenant_id', id)
    .addColumn('group', 'varchar(32)', (c) => c.notNull())
    .addColumn('channel', 'varchar(32)')
    .addColumn('unsubscribed_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('uq_nu_consumer_tenant_group_channel', [
      'consumer_id',
      'tenant_id',
      'group',
      'channel',
    ])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('koovela_identity.notification_unsubscribe').ifExists().execute();
  await db.schema.dropTable('koovela_identity.notification_inbox_item').ifExists().execute();
  await db.schema.dropTable('koovela_identity.notification_destination').ifExists().execute();
  await db.schema.dropTable('koovela_identity.notification_preference').ifExists().execute();
}

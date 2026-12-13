import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('notification_settings')
    .ifNotExists()
    .addColumn('tenant_id', id, (c) => c.primaryKey())
    .addColumn('reminders', 'json', (c) => c.notNull())
    .addColumn('quiet_start', 'varchar(16)', (c) => c.notNull().defaultTo('21:00'))
    .addColumn('quiet_end', 'varchar(16)', (c) => c.notNull().defaultTo('08:00'))
    .addColumn('short_note', 'text')
    .addColumn('discreet_service_ids', 'json', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('notification_message')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('idempotency_key', 'varchar(255)', (c) => c.notNull().unique())
    .addColumn('type_code', 'varchar(128)', (c) => c.notNull())
    .addColumn('recipient_id', id, (c) => c.notNull())
    .addColumn('appointment_id', id)
    .addColumn('state', 'varchar(32)', (c) => c.notNull().defaultTo('queued'))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('notification_delivery')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('message_id', id, (c) => c.notNull().references('notification_message.id'))
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('provider', 'varchar(64)', (c) => c.notNull())
    .addColumn('provider_ref', 'varchar(255)')
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('failure_reason', 'text')
    .addColumn('cost_cents', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('notification_scheduled_reminder')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('index', 'integer', (c) => c.notNull())
    .addColumn('due_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull().defaultTo('pending'))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('uq_nsr_appointment_index', ['appointment_id', 'index'])
    .execute();

  await db.schema
    .createTable('notification_manage_link')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('token_hash', 'varchar(255)', (c) => c.notNull().unique())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('revoked_at', dt)
    .addColumn('uses', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('notification_attendance_confirmation')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull().unique())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('confirmed_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('notification_usage_daily')
    .ifNotExists()
    .addColumn('day', 'date', (c) => c.notNull())
    .addColumn('channel', 'varchar(32)', (c) => c.notNull())
    .addColumn('sent_count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('cost_cents', 'integer', (c) => c.notNull().defaultTo(0))
    .addPrimaryKeyConstraint('pk_nud_day_channel', ['day', 'channel'])
    .execute();

  await db.schema
    .createTable('notification_outbox')
    .ifNotExists()
    .addColumn('id', id, (c) => c.primaryKey())
    .addColumn('event_type', 'varchar(128)', (c) => c.notNull())
    .addColumn('payload', 'json', (c) => c.notNull())
    .addColumn('published_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('notification_outbox').ifExists().execute();
  await db.schema.dropTable('notification_usage_daily').ifExists().execute();
  await db.schema.dropTable('notification_attendance_confirmation').ifExists().execute();
  await db.schema.dropTable('notification_manage_link').ifExists().execute();
  await db.schema.dropTable('notification_scheduled_reminder').ifExists().execute();
  await db.schema.dropTable('notification_delivery').ifExists().execute();
  await db.schema.dropTable('notification_message').ifExists().execute();
  await db.schema.dropTable('notification_settings').ifExists().execute();
}

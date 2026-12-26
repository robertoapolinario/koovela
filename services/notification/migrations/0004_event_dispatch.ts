import { sql, type Kysely } from 'kysely';

/**
 * Consumo dos eventos de agendamento e de série (spec 011, REQ-NOT-014/031/060; spec 013, T045). Expand:
 * - `notification_inbox`: eventos já processados por consumidor;
 * - `notification_appointment_ref` e `notification_series_ref`: o que o domínio precisa saber do
 *   agendamento e da série, só com identificadores, a partir dos eventos;
 * - `notification_message`: dados do evento para montar o texto na hora do envio, tentativas e próxima tentativa.
 */
export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('notification_inbox')
    .addColumn('consumer', 'varchar(120)', (c) => c.notNull())
    .addColumn('event_id', 'char(36)', (c) => c.notNull())
    .addColumn('processed_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('notification_inbox_pk', ['consumer', 'event_id'])
    .execute();

  await db.schema
    .createTable('notification_appointment_ref')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('last_event_at', dt, (c) => c.notNull())
    .execute();

  await db.schema
    .createTable('notification_series_ref')
    .addColumn('series_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .execute();

  await sql`
    ALTER TABLE notification_message
      ADD COLUMN context JSON NULL,
      ADD COLUMN attempts INT NOT NULL DEFAULT 0,
      ADD COLUMN next_attempt_at DATETIME(6) NULL,
      ALGORITHM=INSTANT
  `.execute(db);
  await sql`ALTER TABLE notification_message ADD INDEX ix_nm_state_next (state, next_attempt_at), ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`ALTER TABLE notification_scheduled_reminder ADD INDEX ix_nsr_state_due (state, due_at), ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE notification_scheduled_reminder DROP INDEX ix_nsr_state_due, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`ALTER TABLE notification_message DROP INDEX ix_nm_state_next, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`
    ALTER TABLE notification_message
      DROP COLUMN next_attempt_at,
      DROP COLUMN attempts,
      DROP COLUMN context,
      ALGORITHM=INSTANT
  `.execute(db);
  await db.schema.dropTable('notification_series_ref').ifExists().execute();
  await db.schema.dropTable('notification_appointment_ref').ifExists().execute();
  await db.schema.dropTable('notification_inbox').ifExists().execute();
}

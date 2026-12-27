import { type Kysely, sql } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/** Avaliações no schema do tenant (spec 016, história 1). O nome leva o prefixo do domínio (REQ-TEN-003). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await createOutboxTables(db, 'engagement');

  // Projeção dos agendamentos da 009: só o que decide se e como o atendimento pode ser avaliado.
  await db.schema
    .createTable('engagement_appointment_ref')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('professional_id', id)
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('completed_at', dt)
    .addColumn('last_event_at', dt, (c) => c.notNull())
    .execute();

  // Série de cada agendamento: o pedido sai a cada 5 ocorrências concluídas (REQ-AVA-005).
  await db.schema
    .createTable('engagement_series_occurrence')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('series_id', id, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_eso_series').on('engagement_series_occurrence').column('series_id').execute();

  await db.schema
    .createTable('engagement_review_request')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('stage', 'varchar(16)', (c) => c.notNull().defaultTo('request'))
    .addColumn('next_at', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('ix_err_stage_next').on('engagement_review_request').columns(['stage', 'next_at']).execute();

  await db.schema
    .createTable('engagement_review')
    .addColumn('review_id', id, (c) => c.primaryKey())
    // Uma avaliação por atendimento, para sempre (REQ-AVA-001): a removida continua ocupando o lugar.
    .addColumn('appointment_id', id, (c) => c.notNull().unique())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('professional_id', id)
    .addColumn('rating', 'smallint', (c) => c.notNull())
    .addColumn('tags', 'json', (c) => c.notNull())
    .addColumn('comment', 'varchar(1000)')
    .addColumn('show_first_name', 'boolean', (c) => c.notNull())
    .addColumn('author_display', 'varchar(120)', (c) => c.notNull())
    .addColumn('service_month', 'char(7)', (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('publish_at', dt)
    .addColumn('editable_until', dt, (c) => c.notNull())
    .addColumn('idempotency_key', 'varchar(255)', (c) => c.notNull())
    .addColumn('edited_at', dt)
    .addColumn('removed_at', dt)
    .addColumn('removed_by', 'varchar(16)')
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('ck_er_rating', sql`rating between 1 and 5`)
    .execute();
  await db.schema.createIndex('ix_er_state_publish').on('engagement_review').columns(['state', 'publish_at']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const table of ['engagement_review', 'engagement_review_request', 'engagement_series_occurrence', 'engagement_appointment_ref']) {
    await db.schema.dropTable(table).ifExists().execute();
  }
  await dropOutboxTables(db, 'engagement');
}

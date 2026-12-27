import { type Kysely, sql } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';
import { INITIAL_SPIKE_MIN, INITIAL_TERMS } from '../seeds/moderation-terms.ts';

export const phase = 'expand';
export const space = 'koovela_platform';
export const appendOnly = ['engagement_inbox'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/** Termos da triagem, índice da fila de moderação e outbox global para a trilha da Gestão (spec 016, história 4). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await createOutboxTables(db, 'engagement');

  // Uma linha por versão; vale a maior.
  await db.schema
    .createTable('engagement_moderation_terms')
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('offensive', 'json', (c) => c.notNull())
    .addColumn('health', 'json', (c) => c.notNull())
    .addColumn('spike_min', 'integer', (c) => c.notNull())
    .addColumn('created_by', id)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db
    .insertInto('engagement_moderation_terms')
    .values({ version: 1, offensive: JSON.stringify(INITIAL_TERMS.offensive), health: JSON.stringify(INITIAL_TERMS.health), spike_min: INITIAL_SPIKE_MIN })
    .execute();

  // Só identificadores e prazo: o texto e a nota ficam no schema do tenant.
  await db.schema
    .createTable('engagement_moderation_queue')
    .addColumn('review_id', id, (c) => c.primaryKey())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('due_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_emq_due').on('engagement_moderation_queue').columns(['due_at', 'review_id']).execute();
  await db.schema.createIndex('ix_emq_tenant').on('engagement_moderation_queue').column('tenant_id').execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const table of ['engagement_moderation_queue', 'engagement_moderation_terms']) await db.schema.dropTable(table).ifExists().execute();
  await dropOutboxTables(db, 'engagement');
}

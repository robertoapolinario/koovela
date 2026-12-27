import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;

/** Retenção, denúncia e decisão no schema do tenant (spec 016, história 4). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE engagement_review ADD COLUMN hold_reason VARCHAR(16) NULL, ALGORITHM=INSTANT`.execute(db);
  // Falso enquanto a avaliação retida no envio não foi anunciada aos outros domínios.
  await sql`ALTER TABLE engagement_review ADD COLUMN announced BOOLEAN NOT NULL DEFAULT TRUE, ALGORITHM=INSTANT`.execute(db);

  await db.schema
    .createTable('engagement_review_report')
    .addColumn('report_id', id, (c) => c.primaryKey())
    .addColumn('review_id', id, (c) => c.notNull())
    .addColumn('reporter_id', id, (c) => c.notNull())
    .addColumn('reason', 'varchar(24)', (c) => c.notNull())
    .addColumn('note', 'varchar(500)')
    .addColumn('due_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('moderator_id', id)
    .addColumn('decision_note', 'varchar(1000)')
    .addColumn('decided_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_err_review_state').on('engagement_review_report').columns(['review_id', 'state']).execute();
  await db.schema.createIndex('ix_err_state_due').on('engagement_review_report').columns(['state', 'due_at']).execute();

  // Uma linha por decisão, com o texto que foi julgado: o autor pode corrigir a avaliação depois (REQ-AVA-033 e 034).
  await db.schema
    .createTable('engagement_review_decision')
    .addColumn('decision_id', id, (c) => c.primaryKey())
    .addColumn('review_id', id, (c) => c.notNull())
    .addColumn('report_id', id)
    .addColumn('moderator_id', id, (c) => c.notNull())
    .addColumn('decision', 'varchar(16)', (c) => c.notNull())
    .addColumn('basis', 'varchar(24)', (c) => c.notNull())
    .addColumn('reason', 'varchar(1000)', (c) => c.notNull())
    .addColumn('rating', 'smallint', (c) => c.notNull())
    .addColumn('comment', 'varchar(1000)')
    .addColumn('created_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_erd_review').on('engagement_review_decision').columns(['review_id', 'created_at']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const table of ['engagement_review_decision', 'engagement_review_report']) await db.schema.dropTable(table).ifExists().execute();
  await sql`ALTER TABLE engagement_review DROP COLUMN announced, DROP COLUMN hold_reason, ALGORITHM=INSTANT`.execute(db);
}

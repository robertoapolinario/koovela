import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/** Exibição das avaliações no schema do tenant (spec 016, história 2). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // Soma e contagem dos últimos 12 meses por negócio, filial e profissional (REQ-AVA-012).
  await db.schema
    .createTable('engagement_rating_projection')
    .addColumn('scope', 'varchar(16)', (c) => c.notNull())
    .addColumn('scope_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('sum_12m', 'integer', (c) => c.notNull())
    .addColumn('count_12m', 'integer', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull())
    .addPrimaryKeyConstraint('pk_erp', ['scope', 'scope_id'])
    .execute();
  await db.schema.createIndex('ix_erp_business').on('engagement_rating_projection').column('business_id').execute();

  // Sem linha, as avaliações aparecem: o Proprietário pode desligar (REQ-AVA-010).
  await db.schema
    .createTable('engagement_review_settings')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('show_reviews_on_page', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  // Quem saiu do negócio: as avaliações continuam na média do estabelecimento, sem o perfil público da pessoa.
  await db.schema
    .createTable('engagement_former_professional')
    .addColumn('professional_id', id, (c) => c.primaryKey())
    .addColumn('ended_at', dt, (c) => c.notNull())
    .execute();

  for (const scope of ['business', 'branch', 'professional']) {
    await sql`ALTER TABLE engagement_review ADD INDEX ${sql.ref(`ix_er_${scope}_publish`)} (${sql.ref(`${scope}_id`)}, state, publish_at, review_id), ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const scope of ['business', 'branch', 'professional']) {
    await sql`ALTER TABLE engagement_review DROP INDEX ${sql.ref(`ix_er_${scope}_publish`)}, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  }
  for (const table of ['engagement_former_professional', 'engagement_review_settings', 'engagement_rating_projection']) await db.schema.dropTable(table).ifExists().execute();
}

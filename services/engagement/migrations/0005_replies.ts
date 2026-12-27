import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;

/** Resposta do estabelecimento, uma por avaliação (spec 016, história 3). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_review_reply')
    .addColumn('review_id', id, (c) => c.primaryKey())
    // Conta de quem escreveu o texto atual; o público vê só "estabelecimento".
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('author_role', 'varchar(16)', (c) => c.notNull())
    .addColumn('body', 'varchar(1000)', (c) => c.notNull())
    .addColumn('editable_until', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_review_reply').ifExists().execute();
}

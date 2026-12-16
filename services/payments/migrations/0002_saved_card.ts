import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS payments_saved_card (
      id CHAR(26) PRIMARY KEY,
      consumer_id CHAR(26) NOT NULL,
      psp_card_token VARCHAR(128) NOT NULL,
      brand VARCHAR(32) NOT NULL,
      last4 CHAR(4) NOT NULL,
      exp_month TINYINT NOT NULL,
      exp_year SMALLINT NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('payments_saved_card').ifExists().execute();
}

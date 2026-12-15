import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS payments_fee_config_version (
      id CHAR(26) PRIMARY KEY,
      take_rate_bps INT NOT NULL CHECK (take_rate_bps >= 0),
      booking_fee_cents INT NOT NULL CHECK (booking_fee_cents >= 0),
      idle_fee_bps INT NOT NULL CHECK (idle_fee_bps >= 0),
      valid_from TIMESTAMP(3) NOT NULL,
      approved_by_first CHAR(26) NOT NULL,
      approved_by_second CHAR(26) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('payments_fee_config_version').ifExists().execute();
}

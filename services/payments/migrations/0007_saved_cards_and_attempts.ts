import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'koovela_platform' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_saved_card
      ADD COLUMN consent_purchase_at TIMESTAMP(3) NULL,
      ADD COLUMN consent_fee_at TIMESTAMP(3) NULL,
      ADD COLUMN consent_recurring_at TIMESTAMP(3) NULL,
      ADD COLUMN consent_recurring_revoked_at TIMESTAMP(3) NULL,
      ADD COLUMN removed_at TIMESTAMP(3) NULL,
      ADD COLUMN blocked_at TIMESTAMP(3) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`CREATE INDEX idx_saved_card_consumer ON payments_saved_card (consumer_id, removed_at) ALGORITHM=INPLACE LOCK=NONE`.execute(db);

  await sql`
    CREATE TABLE payments_card_attempt (
      id CHAR(26) PRIMARY KEY,
      consumer_id CHAR(36) NOT NULL,
      device_hash CHAR(64) NULL,
      ip_hash CHAR(64) NULL,
      refused_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_attempt_consumer (consumer_id, refused_at),
      INDEX idx_attempt_device (device_hash, refused_at),
      INDEX idx_attempt_ip (ip_hash, refused_at)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('payments_card_attempt').ifExists().execute();
  await sql`DROP INDEX idx_saved_card_consumer ON payments_saved_card ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`
    ALTER TABLE payments_saved_card
      DROP COLUMN blocked_at,
      DROP COLUMN removed_at,
      DROP COLUMN consent_recurring_revoked_at,
      DROP COLUMN consent_recurring_at,
      DROP COLUMN consent_fee_at,
      DROP COLUMN consent_purchase_at,
      ALGORITHM=INSTANT
  `.execute(db);
}

import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_payment
      ADD COLUMN on_site_method VARCHAR(32) NULL,
      ADD COLUMN voided_at TIMESTAMP(3) NULL,
      ADD COLUMN voided_by CHAR(36) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    CREATE TABLE payments_payment_request (
      id CHAR(26) PRIMARY KEY,
      appointment_id CHAR(36) NOT NULL,
      consumer_id CHAR(36) NULL,
      kind VARCHAR(24) NOT NULL,
      amount_cents BIGINT NOT NULL,
      currency CHAR(3) NOT NULL DEFAULT 'BRL',
      state VARCHAR(24) NOT NULL DEFAULT 'pending',
      payment_id CHAR(26) NULL,
      created_by CHAR(36) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      paid_at TIMESTAMP(3) NULL,
      INDEX idx_pr_appt (appointment_id),
      INDEX idx_pr_consumer (consumer_id)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS payments_payment_request`.execute(db);
  await sql`
    ALTER TABLE payments_payment
      DROP COLUMN voided_by,
      DROP COLUMN voided_at,
      DROP COLUMN on_site_method,
      ALGORITHM=INSTANT
  `.execute(db);
}

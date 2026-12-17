import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_payment
      ADD COLUMN consumer_id CHAR(36) NULL,
      ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'BRL',
      ADD COLUMN psp_fee_cents BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN pix_expires_at TIMESTAMP(3) NULL,
      ADD COLUMN pix_qr_code TEXT NULL,
      ADD COLUMN pix_copy_paste TEXT NULL,
      ADD COLUMN saved_card_id CHAR(26) NULL,
      ADD COLUMN unknown_since TIMESTAMP(3) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_refund
      ADD COLUMN idempotency_key VARCHAR(128) NULL,
      ADD COLUMN reason VARCHAR(255) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`CREATE INDEX idx_payment_appointment_state ON payments_payment (appointment_id, state) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`CREATE INDEX idx_payment_psp_ref ON payments_payment (psp_payment_ref) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`CREATE UNIQUE INDEX ux_refund_idempotency_key ON payments_refund (idempotency_key) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX ux_refund_idempotency_key ON payments_refund ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`DROP INDEX idx_payment_psp_ref ON payments_payment ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`DROP INDEX idx_payment_appointment_state ON payments_payment ALGORITHM=INPLACE LOCK=NONE`.execute(db);

  await sql`
    ALTER TABLE payments_refund
      DROP COLUMN reason,
      DROP COLUMN idempotency_key,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_payment
      DROP COLUMN unknown_since,
      DROP COLUMN saved_card_id,
      DROP COLUMN pix_copy_paste,
      DROP COLUMN pix_qr_code,
      DROP COLUMN pix_expires_at,
      DROP COLUMN psp_fee_cents,
      DROP COLUMN currency,
      DROP COLUMN consumer_id,
      ALGORITHM=INSTANT
  `.execute(db);
}

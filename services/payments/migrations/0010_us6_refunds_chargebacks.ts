import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_refund
      ADD COLUMN actor_id CHAR(36) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_chargeback
      ADD COLUMN psp_chargeback_ref VARCHAR(128) NULL,
      ADD COLUMN reason_code VARCHAR(64) NULL,
      ADD COLUMN due_at TIMESTAMP(3) NULL,
      ADD COLUMN evidence JSON NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    CREATE INDEX idx_chargeback_payment ON payments_chargeback (payment_id) ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX ux_chargeback_psp_ref ON payments_chargeback (psp_chargeback_ref) ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    CREATE TABLE payments_payout_debt (
      id CHAR(26) PRIMARY KEY,
      payee_id CHAR(26) NOT NULL,
      refund_id CHAR(26) NOT NULL,
      amount_cents BIGINT NOT NULL,
      remaining_cents BIGINT NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_payout_debt_payee (payee_id)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS payments_payout_debt`.execute(db);

  await sql`
    DROP INDEX ux_chargeback_psp_ref ON payments_chargeback ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    DROP INDEX idx_chargeback_payment ON payments_chargeback ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    ALTER TABLE payments_chargeback
      DROP COLUMN evidence,
      DROP COLUMN due_at,
      DROP COLUMN reason_code,
      DROP COLUMN psp_chargeback_ref,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_refund
      DROP COLUMN actor_id,
      ALGORITHM=INSTANT
  `.execute(db);
}

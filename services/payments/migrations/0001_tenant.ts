import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE payments_payee (
      id CHAR(26) PRIMARY KEY,
      level VARCHAR(20) NOT NULL CHECK (level IN ('business', 'branch', 'professional')),
      owner_ref CHAR(26) NOT NULL,
      state VARCHAR(20) NOT NULL CHECK (state IN ('under_review', 'active', 'rejected', 'blocked')),
      reject_reason VARCHAR(255) NULL,
      psp_recipient_ref VARCHAR(128) NULL,
      holder_document VARBINARY(255) NOT NULL,
      bank_account VARBINARY(512) NOT NULL,
      verified_at TIMESTAMP(3) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_payment (
      id CHAR(26) PRIMARY KEY,
      appointment_id CHAR(26) NOT NULL,
      kind VARCHAR(20) NOT NULL CHECK (kind IN ('deposit', 'full', 'fine', 'onsite')),
      method VARCHAR(20) NOT NULL CHECK (method IN ('pix', 'credit_card', 'debit_card', 'cash', 'pos')),
      state VARCHAR(20) NOT NULL CHECK (state IN ('pending', 'approved', 'refused', 'refunded', 'expired', 'voided')),
      amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
      idempotency_key VARCHAR(128) NOT NULL UNIQUE,
      psp_payment_ref VARCHAR(128) NULL,
      last_psp_event_at TIMESTAMP(3) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_split (
      id CHAR(26) PRIMARY KEY,
      payment_id CHAR(26) NOT NULL UNIQUE,
      fee_config_version_id CHAR(26) NOT NULL,
      commission_version_id CHAR(26) NULL,
      net_cents BIGINT NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_split_part (
      id CHAR(26) PRIMARY KEY,
      split_id CHAR(26) NOT NULL,
      party VARCHAR(20) NOT NULL CHECK (party IN ('koovela', 'merchant', 'professional')),
      payee_id CHAR(26) NULL,
      amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
      status VARCHAR(20) NOT NULL CHECK (status IN ('settled', 'pending_payee', 'voided')),
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_refund (
      id CHAR(26) PRIMARY KEY,
      payment_id CHAR(26) NOT NULL,
      origin VARCHAR(20) NOT NULL CHECK (origin IN ('policy', 'manual', 'chargeback')),
      state VARCHAR(20) NOT NULL CHECK (state IN ('pending', 'settled', 'failed')),
      amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
      psp_refund_ref VARCHAR(128) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_chargeback (
      id CHAR(26) PRIMARY KEY,
      payment_id CHAR(26) NOT NULL,
      state VARCHAR(20) NOT NULL CHECK (state IN ('opened', 'evidence_submitted', 'won', 'lost')),
      amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
      evidence_package_ref VARCHAR(255) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_journal (
      id CHAR(26) PRIMARY KEY,
      kind VARCHAR(32) NOT NULL,
      reference_id CHAR(26) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_posting (
      id CHAR(26) PRIMARY KEY,
      journal_id CHAR(26) NOT NULL,
      account_code VARCHAR(40) NOT NULL,
      payee_id CHAR(26) NULL,
      amount_cents BIGINT NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_balance_account (
      id CHAR(26) PRIMARY KEY,
      consumer_id CHAR(26) NOT NULL,
      service_id CHAR(26) NOT NULL,
      balance INT NOT NULL CHECK (balance >= 0),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_balance_consumer_service (consumer_id, service_id)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_balance_entry (
      id CHAR(26) PRIMARY KEY,
      account_id CHAR(26) NOT NULL,
      delta INT NOT NULL,
      reference_id CHAR(26) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_idempotency (
      idempotency_key VARCHAR(128) PRIMARY KEY,
      request_hash CHAR(64) NOT NULL,
      response_status INT NOT NULL,
      response_body JSON NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_psp_event (
      id CHAR(26) PRIMARY KEY,
      psp_event_id VARCHAR(128) NOT NULL UNIQUE,
      event_type VARCHAR(64) NOT NULL,
      occurred_at TIMESTAMP(3) NOT NULL,
      processed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_reconciliation_run (
      id CHAR(26) PRIMARY KEY,
      run_date DATE NOT NULL UNIQUE,
      status VARCHAR(20) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_reconciliation_issue (
      id CHAR(26) PRIMARY KEY,
      run_id CHAR(26) NOT NULL,
      payment_id CHAR(26) NULL,
      kind VARCHAR(40) NOT NULL,
      state VARCHAR(20) NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_audit_outbox (
      id CHAR(26) PRIMARY KEY,
      payload JSON NOT NULL,
      published_at TIMESTAMP(3) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_outbox (
      id CHAR(26) PRIMARY KEY,
      event_type VARCHAR(64) NOT NULL,
      payload JSON NOT NULL,
      published_at TIMESTAMP(3) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  const tables = [
    'payments_outbox',
    'payments_audit_outbox',
    'payments_reconciliation_issue',
    'payments_reconciliation_run',
    'payments_psp_event',
    'payments_idempotency',
    'payments_balance_entry',
    'payments_balance_account',
    'payments_posting',
    'payments_journal',
    'payments_chargeback',
    'payments_refund',
    'payments_split_part',
    'payments_split',
    'payments_payment',
    'payments_payee',
  ];
  for (const table of tables) {
    await db.schema.dropTable(table).ifExists().execute();
  }
}

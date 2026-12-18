import { type Kysely, sql } from 'kysely';

/**
 * Spec 012 US8 (T055; research R6; REQ-PAG-060 a 062): livro de saldos no formato do `data-model.md`.
 * - `payments_balance_account`: saldo materializado (`balance`, `reserved`), nunca negativo e nunca com
 *   reserva acima do saldo; travado `FOR UPDATE` a cada lançamento.
 * - `payments_balance_entry`: lançamentos append-only; um único lançamento por conta, tipo e
 *   agendamento, o que torna o reprocessamento idempotente.
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;
export const appendOnly = ['payments_balance_entry'];

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE payments_balance_account (
      account_id CHAR(36) PRIMARY KEY,
      consumer_id CHAR(36) NOT NULL,
      business_id CHAR(36) NOT NULL,
      product_kind VARCHAR(32) NOT NULL,
      package_version_id CHAR(36) NOT NULL,
      scope_branch_id CHAR(36) NULL,
      purchase_payment_id VARCHAR(64) NULL,
      expires_at TIMESTAMP(3) NULL,
      balance INT NOT NULL DEFAULT 0,
      reserved INT NOT NULL DEFAULT 0,
      expiring_notified_for TIMESTAMP(3) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT chk_balance_product CHECK (product_kind IN ('session_package')),
      CONSTRAINT chk_balance_non_negative CHECK (balance >= 0 AND reserved >= 0 AND reserved <= balance),
      UNIQUE KEY ux_balance_purchase (purchase_payment_id),
      INDEX idx_balance_consumer (consumer_id),
      INDEX idx_balance_expires (expires_at)
    )
  `.execute(db);

  await sql`
    CREATE TABLE payments_balance_entry (
      entry_id CHAR(36) PRIMARY KEY,
      account_id CHAR(36) NOT NULL,
      type VARCHAR(16) NOT NULL,
      quantity INT NOT NULL,
      appointment_id CHAR(36) NULL,
      occurred_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      reason VARCHAR(64) NULL,
      CONSTRAINT chk_balance_entry_type CHECK (type IN ('credit', 'reserve', 'consume', 'release', 'expire', 'refund', 'adjust')),
      CONSTRAINT chk_balance_entry_quantity CHECK (quantity > 0),
      CONSTRAINT fk_balance_entry_account FOREIGN KEY (account_id) REFERENCES payments_balance_account (account_id),
      UNIQUE KEY ux_balance_entry_op (account_id, type, appointment_id),
      INDEX idx_balance_entry_account (account_id, occurred_at)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS payments_balance_entry`.execute(db);
  await sql`DROP TABLE IF EXISTS payments_balance_account`.execute(db);
}

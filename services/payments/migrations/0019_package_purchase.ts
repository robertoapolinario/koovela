import { sql, type Kysely } from 'kysely';

/**
 * Spec 012 US8 (T056/T078; REQ-PAG-060/062): registro da compra de pacote de sessões com versão
 * congelada no momento do checkout, permitindo crédito idempotente na aprovação (cartão síncrono ou
 * webhook assíncrono do Pix) e exibição do nome do pacote no saldo do consumidor (T058/T079).
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE payments_package_purchase (
      payment_id CHAR(26) PRIMARY KEY,
      consumer_id CHAR(36) NOT NULL,
      business_id CHAR(36) NOT NULL,
      package_id CHAR(36) NOT NULL,
      package_version_id CHAR(36) NOT NULL,
      package_name VARCHAR(160) NOT NULL,
      sessions INT NOT NULL CHECK (sessions >= 1),
      scope_branch_id CHAR(36) NULL,
      validity_days INT NULL,
      credited_account_id CHAR(36) NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT fk_package_purchase_payment FOREIGN KEY (payment_id) REFERENCES payments_payment (id) ON DELETE CASCADE,
      INDEX idx_package_purchase_consumer (consumer_id, created_at)
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('payments_package_purchase').ifExists().execute();
}

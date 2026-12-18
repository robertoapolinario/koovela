import { type Kysely, sql } from 'kysely';

/**
 * Spec 012 US8 (T055), primeiro passo: as tabelas de saldo criadas na 0001 nunca foram usadas e não
 * seguem o `data-model.md` (ids de 26 caracteres, sem `reserved`, `product_kind`, `scope_branch_id` e
 * `expires_at`). Trocar o tipo dos ids é mudança de contrato, então elas saem aqui, sozinhas, e voltam
 * com o formato do `data-model.md` numa migração `expand` seguinte, no PR do livro de saldos.
 */
export const phase = 'contract' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS payments_balance_entry`.execute(db);
  await sql`DROP TABLE IF EXISTS payments_balance_account`.execute(db);
}

/** Recria o formato da 0001, vazio (a reversão de `contract` é recusada pelo executor; fica para restauração manual). */
export async function down(db: Kysely<unknown>): Promise<void> {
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
}

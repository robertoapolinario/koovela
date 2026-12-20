import { sql, type Kysely } from 'kysely';

/**
 * Contexto congelado do split por pagamento (spec 012 T023/T029/T072; REQ-PAG-040/044).
 *
 * Guarda a versão de taxas da Koovela e os dados de recebedor congelados no momento do checkout,
 * permitindo que a aprovação assíncrona do Pix (ou reconciliação de estado `unknown`) calcule e
 * persista `payments_split` e `payments_split_part` com a taxa efetiva do PSP vinda do webhook.
 * Tabela separada em fase `expand` (sem alterar `payments_payment`) para zero indisponibilidade.
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS payments_payment_split_context (
      payment_id CHAR(26) PRIMARY KEY,
      context_json JSON NOT NULL,
      created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      CONSTRAINT fk_payment_split_ctx_payment FOREIGN KEY (payment_id) REFERENCES payments_payment(id) ON DELETE CASCADE
    )
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('payments_payment_split_context').ifExists().execute();
}

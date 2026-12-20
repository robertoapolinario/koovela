import { sql, type Kysely } from 'kysely';

/**
 * Fase `migrate` da expansão 0014 (`payments_payment.appointment_id` → `appointment_ref`):
 * backfill idempotente em lotes para linhas legadas em que `appointment_ref` está nulo e
 * `appointment_id` está preenchido. Linhas já preenchidas em `appointment_ref` e linhas com
 * ambas as colunas nulas não são alteradas.
 */
export const phase = 'migrate' as const;
export const space = 'tenant' as const;

const BATCH_SIZE = 1000;

export async function up(db: Kysely<unknown>): Promise<void> {
  let affected = 0n;
  do {
    const result = await sql`
      UPDATE payments_payment
      SET appointment_ref = appointment_id
      WHERE appointment_ref IS NULL AND appointment_id IS NOT NULL
      LIMIT 1000
    `.execute(db);
    affected = result.numAffectedRows ?? 0n;
  } while (affected >= BigInt(BATCH_SIZE));
}

export async function down(_db: Kysely<unknown>): Promise<void> {
  // No-op seguro: não é possível distinguir quais linhas tiveram `appointment_ref` preenchido
  // pelo backfill versus gravadas originalmente pela aplicação; reverter causaria perda de dados.
}

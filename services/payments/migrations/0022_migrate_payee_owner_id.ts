import { sql, type Kysely } from 'kysely';

/**
 * Fase `migrate` da expansão 0017 (`payments_payee.owner_ref` → `owner_id`):
 * backfill idempotente em lotes para linhas legadas em que `owner_id` está nulo e
 * `owner_ref` está preenchido. Linhas já preenchidas em `owner_id` e linhas com
 * ambas as colunas nulas não são alteradas.
 */
export const phase = 'migrate' as const;
export const space = 'tenant' as const;

const BATCH_SIZE = 1000;

export async function up(db: Kysely<unknown>): Promise<void> {
  let affected = 0n;
  do {
    const result = await sql`
      UPDATE payments_payee
      SET owner_id = owner_ref
      WHERE owner_id IS NULL AND owner_ref IS NOT NULL
      LIMIT 1000
    `.execute(db);
    affected = result.numAffectedRows ?? 0n;
  } while (affected >= BigInt(BATCH_SIZE));
}

export async function down(_db: Kysely<unknown>): Promise<void> {
  // No-op seguro: não é possível distinguir quais linhas tiveram `owner_id` preenchido pelo
  // backfill versus gravadas originalmente pela aplicação; reverter causaria perda de dados.
}

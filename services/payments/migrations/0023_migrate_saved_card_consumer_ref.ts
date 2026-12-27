import { sql, type Kysely } from 'kysely';

/**
 * Fase `migrate` da expansão 0013 (`payments_saved_card.consumer_id` → `consumer_ref`):
 * backfill idempotente em lotes para linhas legadas em que `consumer_ref` está nulo e
 * `consumer_id` está preenchido. Linhas já preenchidas em `consumer_ref` e linhas com
 * ambas as colunas nulas não são alteradas.
 */
export const phase = 'migrate' as const;
export const space = 'koovela_platform' as const;

const BATCH_SIZE = 1000;

export async function up(db: Kysely<unknown>): Promise<void> {
  let affected = 0n;
  do {
    const result = await sql`
      UPDATE payments_saved_card
      SET consumer_ref = consumer_id
      WHERE consumer_ref IS NULL AND consumer_id IS NOT NULL
      LIMIT 1000
    `.execute(db);
    affected = result.numAffectedRows ?? 0n;
  } while (affected >= BigInt(BATCH_SIZE));
}

export async function down(_db: Kysely<unknown>): Promise<void> {
  // No-op seguro: não é possível distinguir quais linhas tiveram `consumer_ref` preenchido
  // pelo backfill versus gravadas originalmente pela aplicação; reverter causaria perda de dados.
}

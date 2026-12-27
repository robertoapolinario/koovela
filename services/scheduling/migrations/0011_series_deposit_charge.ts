import { sql, type Kysely } from 'kysely';

/**
 * Cobrança automática do sinal de cada vez da série (spec 013, T043; REQ-SER-003).
 * Expand: só uma coluna nova e anulável em `scheduling_series_occurrence`.
 * - `deposit_charge`: `pending` a fazer, `sent` respondida pela 012 (o evento dela confirma), `declined`
 *   recusada. Nula nas vezes sem sinal.
 */
export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_series_occurrence ADD COLUMN deposit_charge ENUM('pending', 'sent', 'declined') NULL, ALGORITHM=INSTANT`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_series_occurrence DROP COLUMN deposit_charge, ALGORITHM=INSTANT`.execute(db);
}

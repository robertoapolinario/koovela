import { sql, type Kysely } from 'kysely';

/**
 * Término do vínculo do profissional da série (spec 013, T044; REQ-SER-042).
 * Expand: só uma coluna nova e anulável em `scheduling_series`.
 * - `professional_ends_on`: último dia do vínculo (007), para a equipe passar a série a outro profissional
 *   ou encerrá-la. Volta a nulo quando a série muda de profissional.
 *
 * O número 0009 fica livre: `infra/migrations/src/__tests__/globals.int.test.ts` o usa numa migração simulada.
 */
export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_series ADD COLUMN professional_ends_on DATE NULL, ALGORITHM=INSTANT`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_series DROP COLUMN professional_ends_on, ALGORITHM=INSTANT`.execute(db);
}

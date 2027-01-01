import { sql, type Kysely } from 'kysely';

export const phase = 'expand';

/**
 * Vínculo com fim agendado (spec 007, T058; REQ-EQP-062): quem pediu o fim numa data futura. Vínculo `active`
 * com esta coluna preenchida é o `ending` do modelo de dados; a regra de estados da tabela não muda, porque
 * trocar um CHECK copia a tabela inteira.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workforce_engagement ADD COLUMN end_requested_by BINARY(16) NULL, ALGORITHM=INSTANT`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workforce_engagement DROP COLUMN end_requested_by, ALGORITHM=INSTANT`.execute(db);
}

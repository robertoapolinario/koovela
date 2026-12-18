import { type Kysely, sql } from 'kysely';

/**
 * O id do consumidor vem da identidade como UUID (36 caracteres), mas `payments_saved_card.consumer_id`
 * nasceu CHAR(26) (0002). Alargar a coluna exige cópia da tabela (MySQL recusa INSTANT e INPLACE), o que
 * fere o DDL sem indisponibilidade (REQ-TEN-032). Expand: coluna nova `consumer_ref` CHAR(36) e a antiga
 * passa a aceitar NULL; o código grava a nova (e a antiga quando cabe) e lê as duas. A cópia da antiga para
 * a nova e a remoção da antiga ficam para as fases migrate e contract seguintes. Aprovado pelo Roberto em
 * 2026-12-18 (alargamento do consumer_id do cartão para 36).
 */
export const phase = 'expand' as const;
export const space = 'koovela_platform' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_saved_card ADD COLUMN consumer_ref CHAR(36) NULL, ALGORITHM=INSTANT`.execute(db);
  await sql`ALTER TABLE payments_saved_card MODIFY consumer_id CHAR(26) NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`CREATE INDEX idx_saved_card_consumer_ref ON payments_saved_card (consumer_ref, removed_at) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX idx_saved_card_consumer_ref ON payments_saved_card ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  // Cartões gravados só com UUID (consumer_id NULL) não cabem no formato anterior: o down falha nesse caso
  // em vez de apagar dados (NOT NULL recusa a linha).
  await sql`ALTER TABLE payments_saved_card MODIFY consumer_id CHAR(26) NOT NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`ALTER TABLE payments_saved_card DROP COLUMN consumer_ref, ALGORITHM=INSTANT`.execute(db);
}

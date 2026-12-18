import { type Kysely, sql } from 'kysely';

/**
 * O dono do recebedor (negócio, filial ou profissional) tem id UUID (36 caracteres), mas
 * `payments_payee.owner_ref` nasceu CHAR(26) (0001), e o cadastro de recebedor real falha. Alargar a coluna
 * exige cópia da tabela (MySQL recusa INSTANT e INPLACE), o que fere o DDL sem indisponibilidade (REQ-TEN-032).
 * Expand, como no cartão (0013) e no pagamento (0014): coluna nova `owner_id` CHAR(36) e a antiga passa a
 * aceitar NULL; o código grava a nova (e a antiga quando cabe) e lê as duas. A cópia e a remoção da antiga
 * ficam para as fases migrate e contract seguintes. Aprovado pelo Roberto em 2026-12-18 (owner_ref do
 * recebedor para 36).
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_payee ADD COLUMN owner_id CHAR(36) NULL, ALGORITHM=INSTANT`.execute(
    db,
  );
  await sql`ALTER TABLE payments_payee MODIFY owner_ref CHAR(26) NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(
    db,
  );
  await sql`CREATE INDEX idx_payee_owner_id ON payments_payee (owner_id, level) ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX idx_payee_owner_id ON payments_payee ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  // Recebedores gravados só com UUID (owner_ref NULL) não cabem no formato anterior: o down falha nesse caso
  // em vez de apagar dados (NOT NULL recusa a linha).
  await sql`ALTER TABLE payments_payee MODIFY owner_ref CHAR(26) NOT NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(
    db,
  );
  await sql`ALTER TABLE payments_payee DROP COLUMN owner_id, ALGORITHM=INSTANT`.execute(db);
}

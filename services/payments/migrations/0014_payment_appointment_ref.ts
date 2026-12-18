import { type Kysely, sql } from 'kysely';

/**
 * O agendamento da 009 tem id UUID (36 caracteres), mas `payments_payment.appointment_id` nasceu CHAR(26)
 * (0001). Alargar a coluna exige cópia da tabela (MySQL recusa INSTANT e INPLACE), o que fere o DDL sem
 * indisponibilidade (REQ-TEN-032). Expand, como no cartão (0013): coluna nova `appointment_ref` CHAR(36) e a
 * antiga passa a aceitar NULL; o código grava a nova (e a antiga quando cabe) e lê as duas. A cópia e a
 * remoção da antiga ficam para as fases migrate e contract seguintes. Aprovado pelo Roberto em 2026-12-18
 * (alargamento do appointment_id dos pagamentos para 36).
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_payment ADD COLUMN appointment_ref CHAR(36) NULL, ALGORITHM=INSTANT`.execute(db);
  await sql`ALTER TABLE payments_payment MODIFY appointment_id CHAR(26) NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`CREATE INDEX idx_payment_appointment_ref_state ON payments_payment (appointment_ref, state) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX idx_payment_appointment_ref_state ON payments_payment ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  // Pagamentos gravados só com UUID (appointment_id NULL) não cabem no formato anterior: o down falha nesse
  // caso em vez de apagar dados (NOT NULL recusa a linha).
  await sql`ALTER TABLE payments_payment MODIFY appointment_id CHAR(26) NOT NULL, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  await sql`ALTER TABLE payments_payment DROP COLUMN appointment_ref, ALGORITHM=INSTANT`.execute(db);
}

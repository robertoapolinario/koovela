import { type Kysely, sql } from 'kysely';

/**
 * Filial do agendamento no pagamento (spec 012, T028): o checkout grava a filial informada pela 009, base do
 * financeiro por filial e do escopo do Gerente na US7 (REQ-PAG-070/071). Expand: coluna anulável, INSTANT;
 * pagamentos antigos ficam sem filial.
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_payment ADD COLUMN branch_id CHAR(36) NULL, ALGORITHM=INSTANT`.execute(
    db,
  );
  await sql`CREATE INDEX idx_payment_branch_created ON payments_payment (branch_id, created_at) ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX idx_payment_branch_created ON payments_payment ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  await sql`ALTER TABLE payments_payment DROP COLUMN branch_id, ALGORITHM=INSTANT`.execute(db);
}

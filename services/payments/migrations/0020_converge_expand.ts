import { sql, type Kysely } from 'kysely';

/**
 * Spec 012 convergence (T069/T077/T085): expansão compatível com zero indisponibilidade no schema
 * do tenant (`ALGORITHM=INSTANT` para colunas anuláveis, `ALGORITHM=INPLACE LOCK=NONE` para índice).
 *
 * - `payments_split_part.professional_id` CHAR(36) NULL: permite liberar splits `pending_professional`
 *   mesmo quando o id do colaborador é UUID de 36 chars (que não cabe em `payee_id` CHAR(26)).
 * - `payments_split_part.step_index` INT NULL e `commission_rule_version_id` CHAR(36) NULL:
 *   rastreabilidade por etapa de combo com troca (T069).
 * - `payments_payee.pending_bank_account` VARBINARY(512) NULL e `pending_psp_recipient_ref` VARCHAR(128) NULL:
 *   guarda a nova conta bancária cifrada até a confirmação pelo webhook do PSP (US1 AC4).
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_split_part
      ADD COLUMN professional_id CHAR(36) NULL,
      ADD COLUMN step_index INT NULL,
      ADD COLUMN commission_rule_version_id CHAR(36) NULL,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    CREATE INDEX idx_split_part_pending_pro
      ON payments_split_part (professional_id, status)
      ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    ALTER TABLE payments_payee
      ADD COLUMN pending_bank_account VARBINARY(512) NULL,
      ADD COLUMN pending_psp_recipient_ref VARCHAR(128) NULL,
      ALGORITHM=INSTANT
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_payee
      DROP COLUMN pending_psp_recipient_ref,
      DROP COLUMN pending_bank_account,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    DROP INDEX idx_split_part_pending_pro ON payments_split_part
      ALGORITHM=INPLACE LOCK=NONE
  `.execute(db);

  await sql`
    ALTER TABLE payments_split_part
      DROP COLUMN commission_rule_version_id,
      DROP COLUMN step_index,
      DROP COLUMN professional_id,
      ALGORITHM=INSTANT
  `.execute(db);
}

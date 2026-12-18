import { type Kysely, sql } from 'kysely';

/**
 * Conciliação diária (spec 012, US7, T051): a divergência guarda as referências, os valores comparados e o
 * fechamento com justificativa (`data-model.md` `payments_reconciliation_issue`: `refs`, `state` open → closed
 * com `justification`; REQ-PAG-072). Expand: colunas anuláveis (INSTANT) e índices sem bloqueio. A chave única
 * impede abrir duas vezes a mesma divergência na mesma rodada.
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_reconciliation_issue
      ADD COLUMN issue_key VARCHAR(191) NULL,
      ADD COLUMN refs JSON NULL,
      ADD COLUMN expected_cents BIGINT NULL,
      ADD COLUMN actual_cents BIGINT NULL,
      ADD COLUMN justification TEXT NULL,
      ADD COLUMN closed_at TIMESTAMP(3) NULL,
      ADD COLUMN closed_by CHAR(36) NULL,
      ALGORITHM=INSTANT
  `.execute(db);
  await sql`CREATE UNIQUE INDEX uq_recon_issue_run_key ON payments_reconciliation_issue (run_id, issue_key) ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  await sql`CREATE INDEX idx_recon_issue_state ON payments_reconciliation_issue (state, created_at) ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  await sql`
    ALTER TABLE payments_reconciliation_run
      ADD COLUMN finished_at TIMESTAMP(3) NULL,
      ADD COLUMN issue_count INT NULL,
      ALGORITHM=INSTANT
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_reconciliation_run DROP COLUMN finished_at, DROP COLUMN issue_count, ALGORITHM=INSTANT`.execute(
    db,
  );
  await sql`DROP INDEX idx_recon_issue_state ON payments_reconciliation_issue ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  await sql`DROP INDEX uq_recon_issue_run_key ON payments_reconciliation_issue ALGORITHM=INPLACE LOCK=NONE`.execute(
    db,
  );
  await sql`
    ALTER TABLE payments_reconciliation_issue
      DROP COLUMN issue_key,
      DROP COLUMN refs,
      DROP COLUMN expected_cents,
      DROP COLUMN actual_cents,
      DROP COLUMN justification,
      DROP COLUMN closed_at,
      DROP COLUMN closed_by,
      ALGORITHM=INSTANT
  `.execute(db);
}

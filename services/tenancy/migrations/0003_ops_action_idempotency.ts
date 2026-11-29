import { sql, type Kysely } from 'kysely';

/**
 * Chave de idempotência das ações da tela G03 (spec 002, T069/T071; data-model.md
 * `ops_action_log.idempotency_key`): a mesma ação repetida com a mesma `Idempotency-Key` pelo mesmo
 * ator não gera segunda execução nem segunda linha (REQ-TEN-051). E o alvo das ações sobre uma
 * execução de migração (`reprocess`, `rollback`): `target_run_id`; e o `correlation_id`, que a trilha
 * da spec 004 exige (audit-record.v1). Colunas nulas: linhas anteriores
 * e as do CLI seguem válidas.
 */
export const phase = 'expand';
export const space = 'koovela_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE tenancy_ops_action_log ADD COLUMN idempotency_key VARCHAR(128) NULL, ADD COLUMN target_run_id BINARY(16) NULL, ADD COLUMN correlation_id BINARY(16) NULL, ALGORITHM=INSTANT`.execute(db);
  await sql`CREATE UNIQUE INDEX tenancy_ops_action_log_idem ON tenancy_ops_action_log (actor_id, idempotency_key) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX tenancy_ops_action_log_idem ON tenancy_ops_action_log ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`ALTER TABLE tenancy_ops_action_log DROP COLUMN correlation_id, DROP COLUMN target_run_id, DROP COLUMN idempotency_key, ALGORITHM=INSTANT`.execute(db);
}

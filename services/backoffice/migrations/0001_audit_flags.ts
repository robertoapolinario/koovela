import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Trilha de auditoria e feature flags (spec 004, T008; data-model.md §2 e §3). Tabelas `backoffice_*`
 * no espaço compartilhado `koovela_platform` (research R1). UUIDv7 em BINARY(16), datas UTC.
 *
 * - `backoffice_audit_log`: append-only (só INSERT/SELECT para o role do domínio; REQ-AUD-010),
 *   particionada por faixa de `seq` (research R4). Toda chave única de tabela particionada precisa
 *   conter a coluna de partição, então a deduplicação por `audit_id` (REQ-AUD-004) fica no inbox do
 *   consumidor `backoffice.audit.ingest`, gravado na mesma transação do registro.
 * - `backoffice_audit_head`: cabeça da cadeia (último `seq` e `hash`), linha única travada pelo único
 *   escritor (o consumidor), o que garante `seq` contínuo e a ordem do encadeamento.
 * - `backoffice_audit_subject`: nomes e e-mails de exibição cifrados, apagáveis pela 022 sem tocar na
 *   cadeia (REQ-AUD-014), com o anel de chaves próprio `backoffice_crypto_key` (research R9 da 003).
 */
export const phase = 'expand';
export const space = 'koovela_platform';
export const appendOnly = ['backoffice_audit_log', 'backoffice_inbox', 'backoffice_dpo_grant'];

const id = 'binary(16)';
const hash = 'binary(32)';
const dt3 = sql`datetime(3)`;
const now3 = sql`CURRENT_TIMESTAMP(3)`;
const sealed = 'varchar(1024)';

/** Partições de 5 milhões de registros (cerca de meio ano na escala inicial) e uma final aberta. */
const PARTITION_SIZE = 5_000_000;
const PARTITIONS = 20;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  const parts = Array.from({ length: PARTITIONS }, (_, i) => `PARTITION p${String(i).padStart(2, '0')} VALUES LESS THAN (${(i + 1) * PARTITION_SIZE + 1})`);
  // data-model.md `backoffice_audit_log.*`
  await sql
    .raw(
      `CREATE TABLE backoffice_audit_log (
        seq BIGINT UNSIGNED NOT NULL,
        audit_id BINARY(16) NOT NULL,
        prev_hash BINARY(32) NOT NULL,
        hash BINARY(32) NOT NULL,
        occurred_at DATETIME(3) NOT NULL,
        ingested_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        category VARCHAR(16) NOT NULL,
        action VARCHAR(96) NOT NULL,
        result VARCHAR(8) NOT NULL,
        actor_id BINARY(16) NOT NULL,
        actor_profile VARCHAR(16) NOT NULL,
        tenant_id BINARY(16) NULL,
        support_session_id BINARY(16) NULL,
        target_type VARCHAR(32) NULL,
        target_id VARCHAR(64) NULL,
        justification VARCHAR(500) NULL,
        ip VARBINARY(16) NULL,
        request_id BINARY(16) NOT NULL,
        correlation_id BINARY(16) NOT NULL,
        source_domain VARCHAR(32) NOT NULL,
        details JSON NULL,
        PRIMARY KEY (seq),
        KEY backoffice_audit_log_tenant (tenant_id, occurred_at),
        KEY backoffice_audit_log_actor (actor_id, occurred_at),
        KEY backoffice_audit_log_action (action, occurred_at),
        KEY backoffice_audit_log_time (occurred_at),
        KEY backoffice_audit_log_correlation (correlation_id),
        KEY backoffice_audit_log_support (support_session_id),
        KEY backoffice_audit_log_audit_id (audit_id),
        CONSTRAINT backoffice_audit_log_category CHECK (category IN ('management','financial','support','tenant_admin','audit_access')),
        CONSTRAINT backoffice_audit_log_result CHECK (result IN ('allowed','denied'))
      ) PARTITION BY RANGE (seq) (${parts.join(', ')}, PARTITION pmax VALUES LESS THAN MAXVALUE)`,
    )
    .execute(db);

  await db.schema
    .createTable('backoffice_audit_head')
    .addColumn('id', 'smallint', (c) => c.primaryKey())
    .addColumn('last_seq', 'bigint', (c) => c.notNull().unsigned())
    .addColumn('last_hash', hash, (c) => c.notNull())
    .addColumn('updated_at', dt3, (c) => c.notNull().defaultTo(now3))
    .addCheckConstraint('backoffice_audit_head_single', sql`id = 1`)
    .execute();
  await sql`INSERT INTO backoffice_audit_head (id, last_seq, last_hash) VALUES (1, 0, ${Buffer.alloc(32)})`.execute(db);

  // data-model.md `backoffice_audit_seal.*`
  await db.schema
    .createTable('backoffice_audit_seal')
    .addColumn('seal_date', 'date', (c) => c.primaryKey())
    .addColumn('first_seq', 'bigint', (c) => c.unsigned())
    .addColumn('last_seq', 'bigint', (c) => c.unsigned())
    .addColumn('record_count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('last_hash', hash)
    .addColumn('merkle_root', hash)
    .addColumn('external_uri', 'varchar(512)')
    .addColumn('written_at', dt3)
    .addColumn('status', 'varchar(8)', (c) => c.notNull().defaultTo('pending'))
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('broken_seq', 'bigint', (c) => c.unsigned())
    .addColumn('verified_at', dt3)
    .addCheckConstraint('backoffice_audit_seal_status', sql`status IN ('pending','written','failed')`)
    .execute();

  // data-model.md `backoffice_audit_subject.*` (🔒 cifrados; apagáveis pela 022)
  await db.schema
    .createTable('backoffice_crypto_key')
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('wrapped_dek', 'varchar(255)', (c) => c.notNull())
    .addColumn('created_at', dt3, (c) => c.notNull().defaultTo(now3))
    .execute();
  await db.schema
    .createTable('backoffice_audit_subject')
    .addColumn('subject_id', id, (c) => c.primaryKey())
    .addColumn('display_name', sealed)
    .addColumn('email', sealed)
    .addColumn('anonymized_at', dt3)
    .addColumn('updated_at', dt3, (c) => c.notNull().defaultTo(now3))
    .execute();

  // data-model.md `backoffice_audit_query.*`
  await db.schema
    .createTable('backoffice_audit_query')
    .addColumn('query_id', id, (c) => c.primaryKey())
    .addColumn('actor_id', id, (c) => c.notNull())
    .addColumn('actor_profile', 'varchar(16)', (c) => c.notNull())
    .addColumn('kind', 'varchar(8)', (c) => c.notNull())
    .addColumn('filters', 'json', (c) => c.notNull())
    .addColumn('justification', 'varchar(500)')
    .addColumn('status', 'varchar(8)', (c) => c.notNull().defaultTo('pending'))
    .addColumn('result_uri', 'varchar(512)')
    .addColumn('result_key', sealed)
    .addColumn('record_count', 'integer')
    .addColumn('created_at', dt3, (c) => c.notNull().defaultTo(now3))
    .addColumn('expires_at', dt3)
    .addCheckConstraint('backoffice_audit_query_kind', sql`kind IN ('search','export')`)
    .addCheckConstraint('backoffice_audit_query_status', sql`status IN ('pending','ready','failed','expired')`)
    .addCheckConstraint('backoffice_audit_query_export_justified', sql`kind <> 'export' OR justification IS NOT NULL`)
    .execute();
  await db.schema.createIndex('backoffice_audit_query_actor').on('backoffice_audit_query').columns(['actor_id', 'created_at']).execute();

  // Acesso temporário do DPO (REQ-AUD-023): concessão por prazo fixo, só inclusão.
  await db.schema
    .createTable('backoffice_dpo_grant')
    .addColumn('grant_id', id, (c) => c.primaryKey())
    .addColumn('account_id', id, (c) => c.notNull())
    .addColumn('granted_by', id, (c) => c.notNull())
    .addColumn('justification', 'varchar(500)', (c) => c.notNull())
    .addColumn('created_at', dt3, (c) => c.notNull().defaultTo(now3))
    .addColumn('expires_at', dt3, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('backoffice_dpo_grant_account').on('backoffice_dpo_grant').columns(['account_id', 'expires_at']).execute();

  // data-model.md `backoffice_feature_flag.*`
  await db.schema
    .createTable('backoffice_feature_flag')
    .addColumn('flag_key', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('type', 'varchar(12)', (c) => c.notNull())
    .addColumn('description', 'varchar(500)', (c) => c.notNull())
    .addColumn('owner', 'varchar(64)', (c) => c.notNull())
    .addColumn('safe_value', 'boolean', (c) => c.notNull())
    .addColumn('client', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('remove_by', 'date')
    .addColumn('state', 'varchar(8)', (c) => c.notNull().defaultTo('active'))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('last_evaluated_at', dt3)
    .addColumn('updated_at', dt3, (c) => c.notNull().defaultTo(now3))
    .addCheckConstraint('backoffice_feature_flag_type', sql`type IN ('release','kill_switch','ops')`)
    .addCheckConstraint('backoffice_feature_flag_state', sql`state IN ('active','expired','unused','removed')`)
    .execute();

  // data-model.md `backoffice_feature_flag_version.*`: versões imutáveis, `config` por ambiente.
  await db.schema
    .createTable('backoffice_feature_flag_version')
    .addColumn('flag_key', 'varchar(64)', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('environment', 'varchar(12)', (c) => c.notNull())
    .addColumn('config', 'json', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('justification', 'varchar(500)', (c) => c.notNull())
    .addColumn('reverted_from', 'integer')
    .addColumn('created_at', dt3, (c) => c.notNull().defaultTo(now3))
    .addPrimaryKeyConstraint('backoffice_feature_flag_version_pk', ['flag_key', 'version'])
    .addCheckConstraint('backoffice_feature_flag_version_env', sql`environment IN ('staging','production')`)
    .execute();

  await createOutboxTables(db, 'backoffice');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'backoffice');
  for (const t of [
    'backoffice_feature_flag_version',
    'backoffice_feature_flag',
    'backoffice_dpo_grant',
    'backoffice_audit_query',
    'backoffice_audit_subject',
    'backoffice_crypto_key',
    'backoffice_audit_seal',
    'backoffice_audit_head',
    'backoffice_audit_log',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

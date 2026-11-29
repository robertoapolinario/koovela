import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Registro de tenants em `koovela_platform` (spec 002, T019; data-model.md §1). O espaço é
 * compartilhado por prefixo de tabela: todas as tabelas do `tenancy` são `tenancy_*` (research R2).
 * Ids UUIDv7 em BINARY(16) e datas em DATETIME(6) UTC (CONST 4.3).
 */
export const phase = 'expand';
export const space = 'koovela_platform';
/** Só `INSERT`/`SELECT` para o role do domínio (data-model §4; research R3). */
export const appendOnly = ['tenancy_tenant_state_transition', 'tenancy_ops_action_log', 'tenancy_inbox'];

const STATES = "'provisioning', 'active', 'migration_pending', 'suspended', 'archived', 'provisioning_failed'";
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // data-model.md `tenant.state`, `tenant.schema_name`, `tenant.synthetic`
  await db.schema
    .createTable('tenancy_tenant')
    .addColumn('tenant_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('schema_name', 'varchar(64)', (c) => c.notNull().unique())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('state_reason', 'varchar(64)')
    .addColumn('synthetic', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('last_migrated_at', dt)
    .addCheckConstraint('tenancy_tenant_state_ck', sql.raw(`state IN (${STATES})`))
    .addCheckConstraint('tenancy_tenant_schema_ck', sql`schema_name REGEXP '^t_[0-9a-f]{32}$'`)
    .execute();

  // data-model.md `tenant_suspension.reason`, `tenant_suspension.ended_at`: um motivo aberto por origem.
  await db.schema
    .createTable('tenancy_tenant_suspension')
    .addColumn('suspension_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('reason', 'varchar(32)', (c) => c.notNull())
    .addColumn('source', 'varchar(32)', (c) => c.notNull())
    .addColumn('started_at', dt, (c) => c.notNull())
    .addColumn('ended_at', dt)
    .addCheckConstraint('tenancy_tenant_suspension_reason_ck', sql`reason IN ('billing_overdue', 'fraud', 'version_lag', 'restore', 'manual')`)
    .execute();
  await sql`CREATE UNIQUE INDEX tenancy_tenant_suspension_open ON tenancy_tenant_suspension (tenant_id, reason, source, (IF(ended_at IS NULL, 1, NULL)))`.execute(db);

  // data-model.md `tenant_domain_version.domain`, `tenant_domain_version.phase`
  await db.schema
    .createTable('tenancy_tenant_domain_version')
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('domain', 'varchar(32)', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('phase', 'varchar(8)', (c) => c.notNull())
    .addColumn('applied_at', dt, (c) => c.notNull())
    .addPrimaryKeyConstraint('tenancy_tenant_domain_version_pk', ['tenant_id', 'domain'])
    .addCheckConstraint('tenancy_tenant_domain_version_phase_ck', sql`phase IN ('expand', 'migrate', 'contract')`)
    .execute();

  // Append-only (só INSERT/SELECT): data-model.md `tenant_state_transition.*`
  await db.schema
    .createTable('tenancy_tenant_state_transition')
    .addColumn('transition_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('from_state', 'varchar(32)')
    .addColumn('to_state', 'varchar(32)', (c) => c.notNull())
    .addColumn('actor_type', 'varchar(16)', (c) => c.notNull())
    .addColumn('actor_id', 'varchar(64)', (c) => c.notNull())
    .addColumn('reason', 'varchar(500)', (c) => c.notNull())
    .addColumn('correlation_id', 'binary(16)', (c) => c.notNull())
    .addColumn('occurred_at', dt, (c) => c.notNull())
    .addCheckConstraint('tenancy_tenant_state_transition_actor_ck', sql`actor_type IN ('system', 'sre', 'service')`)
    .addCheckConstraint('tenancy_tenant_state_transition_to_ck', sql.raw(`to_state IN (${STATES})`))
    .execute();
  await db.schema.createIndex('tenancy_tenant_state_transition_tenant').on('tenancy_tenant_state_transition').columns(['tenant_id', 'occurred_at']).execute();

  // data-model.md `provisioning_request.idempotency_key` (UNIQUE), `.attempts`, `.status`, `.last_error_code`
  await db.schema
    .createTable('tenancy_provisioning_request')
    .addColumn('request_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('idempotency_key', 'varchar(128)', (c) => c.notNull().unique())
    .addColumn('attempts', sql`tinyint`, (c) => c.notNull().defaultTo(0))
    .addColumn('status', 'varchar(16)', (c) => c.notNull())
    .addColumn('last_error_code', 'varchar(64)')
    .addColumn('started_at', dt)
    .addColumn('finished_at', dt)
    .addCheckConstraint('tenancy_provisioning_request_status_ck', sql`status IN ('pending', 'running', 'succeeded', 'failed')`)
    .execute();

  // data-model.md `migration_run.kind`, `.status` (no máximo uma `running` por ambiente), `.canary_size`
  await db.schema
    .createTable('tenancy_migration_run')
    .addColumn('run_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('environment', 'varchar(16)', (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('target', 'json', (c) => c.notNull())
    .addColumn('canary_size', 'integer', (c) => c.notNull())
    .addColumn('status', 'varchar(32)', (c) => c.notNull())
    .addColumn('succeeded', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('failed', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('pending', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('started_by', 'varchar(64)', (c) => c.notNull())
    .addColumn('started_at', dt, (c) => c.notNull())
    .addColumn('finished_at', dt)
    .addColumn('heartbeat_at', dt, (c) => c.notNull())
    .addColumn('running_environment', 'varchar(16)', (c) => c.generatedAlwaysAs(sql`IF(status = 'running', environment, NULL)`).stored())
    .addCheckConstraint('tenancy_migration_run_kind_ck', sql`kind IN ('apply', 'reprocess', 'rollback')`)
    .addCheckConstraint(
      'tenancy_migration_run_status_ck',
      sql`status IN ('running', 'canary_failed', 'completed', 'completed_with_failures', 'failed')`,
    )
    .execute();
  await db.schema.createIndex('tenancy_migration_run_one_running').on('tenancy_migration_run').column('running_environment').unique().execute();

  // data-model.md `migration_tenant_result.result`, `.error_code`, `.error_detail` (só estrutura, código e posição)
  await db.schema
    .createTable('tenancy_migration_tenant_result')
    .addColumn('run_id', 'binary(16)', (c) => c.notNull().references('tenancy_migration_run.run_id'))
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('domain', 'varchar(32)', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('result', 'varchar(16)', (c) => c.notNull())
    .addColumn('error_code', 'varchar(64)')
    .addColumn('error_detail', 'varchar(500)')
    .addColumn('duration_ms', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('tenancy_migration_tenant_result_pk', ['run_id', 'tenant_id', 'domain'])
    .addCheckConstraint('tenancy_migration_tenant_result_result_ck', sql`result IN ('succeeded', 'failed', 'skipped')`)
    .execute();

  // data-model.md `global_space.name`, `.owner_domain`, `.version`
  await db.schema
    .createTable('tenancy_global_space')
    .addColumn('name', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('owner_domain', 'varchar(32)', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(0))
    .addCheckConstraint('tenancy_global_space_name_ck', sql`name IN ('koovela_identity', 'koovela_platform', 'koovela_projections')`)
    .execute();

  // data-model.md `tenant_restore.temp_schema`, `.status`, `.approved_by` (obrigatório para swapped), `.cleanup_due_at`
  await db.schema
    .createTable('tenancy_tenant_restore')
    .addColumn('restore_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull().references('tenancy_tenant.tenant_id'))
    .addColumn('restore_point', dt, (c) => c.notNull())
    .addColumn('temp_schema', 'varchar(64)', (c) => c.notNull())
    .addColumn('status', 'varchar(32)', (c) => c.notNull())
    .addColumn('approved_by', 'varchar(64)')
    .addColumn('cleanup_due_at', dt)
    .addCheckConstraint(
      'tenancy_tenant_restore_status_ck',
      sql`status IN ('restoring', 'ready_for_review', 'approved', 'swapped', 'discarded', 'failed')`,
    )
    .addCheckConstraint('tenancy_tenant_restore_temp_ck', sql`temp_schema REGEXP '^r_[0-9a-f]{32}_[0-9]+$'`)
    .addCheckConstraint('tenancy_tenant_restore_approval_ck', sql`status NOT IN ('approved', 'swapped') OR approved_by IS NOT NULL`)
    .execute();

  // Append-only (só INSERT/SELECT): data-model.md `ops_action_log.action`, `ops_action_log.ip`
  await db.schema
    .createTable('tenancy_ops_action_log')
    .addColumn('action_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('actor_id', 'varchar(64)', (c) => c.notNull())
    .addColumn('action', 'varchar(32)', (c) => c.notNull())
    // Sem FK: o registro sobrevive ao `purge` do tenant (REQ-TEN-013).
    .addColumn('target_tenant_id', 'binary(16)')
    .addColumn('justification', 'varchar(500)', (c) => c.notNull())
    .addColumn('ip', 'varchar(45)', (c) => c.notNull())
    .addColumn('request_id', 'varchar(64)', (c) => c.notNull())
    .addColumn('occurred_at', dt, (c) => c.notNull())
    .addCheckConstraint(
      'tenancy_ops_action_log_action_ck',
      sql`action IN ('provision', 'reprocess', 'rollback', 'suspend', 'reactivate', 'archive', 'restore_approve', 'purge')`,
    )
    .execute();

  // Outbox e inbox do `tenancy` (tenancy_outbox, tenancy_inbox), conforme a 001.
  await createOutboxTables(db, 'tenancy');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'tenancy');
  for (const t of [
    'tenancy_ops_action_log',
    'tenancy_tenant_restore',
    'tenancy_global_space',
    'tenancy_migration_tenant_result',
    'tenancy_migration_run',
    'tenancy_provisioning_request',
    'tenancy_tenant_state_transition',
    'tenancy_tenant_domain_version',
    'tenancy_tenant_suspension',
    'tenancy_tenant',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

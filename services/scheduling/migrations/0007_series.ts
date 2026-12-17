import { sql, type Kysely } from 'kysely';

/**
 * Séries recorrentes (spec 013, T007; data-model.md). Expand: só tabelas novas no schema do tenant.
 * - `scheduling_series`: a série, com estado, forma de pagamento e motivo de fim;
 * - `scheduling_series_rule_version`: regra imutável, nova a cada mudança "esta e as próximas";
 * - `scheduling_series_occurrence`: PK `(series_id, sequence)`, que torna a materialização idempotente;
 * - `scheduling_series_change`: registro append-only das mudanças (REQ-SER-034);
 * - `scheduling_series_settings`: configuração do negócio (criação pelo consumidor, REQ-SER-002;
 *   N faltas seguidas para a pausa, REQ-SER-043).
 */
export const phase = 'expand';
export const appendOnly = ['scheduling_series_rule_version', 'scheduling_series_change'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_series')
    .addColumn('series_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('origin_appointment_id', id, (c) => c.notNull().unique())
    .addColumn('payment_mode', 'varchar(32)', (c) => c.notNull())
    .addColumn('package_account_id', id)
    .addColumn('card_authorization_ref', 'varchar(64)')
    .addColumn('state', 'varchar(24)', (c) => c.notNull().defaultTo('active'))
    .addColumn('paused_from', dt)
    .addColumn('paused_until', dt)
    .addColumn('consecutive_no_shows', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('end_reason', 'varchar(24)')
    .addColumn('created_by', id, (c) => c.notNull())
    .addColumn('created_by_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('chk_series_state', sql`state IN ('active', 'paused', 'paused_for_no_shows', 'awaiting_payment', 'ended')`)
    .addCheckConstraint('chk_series_payment', sql`payment_mode IN ('deposit_per_occurrence', 'package', 'on_site')`)
    .addCheckConstraint('chk_series_package', sql`payment_mode <> 'package' OR package_account_id IS NOT NULL`)
    .addCheckConstraint('chk_series_end_reason', sql`end_reason IS NULL OR end_reason IN ('finished', 'manual', 'professional_left', 'consumer_deleted')`)
    .addCheckConstraint('chk_series_ended', sql`(state = 'ended') = (end_reason IS NOT NULL)`)
    .addCheckConstraint(
      'chk_series_pause',
      sql`paused_until IS NULL OR (paused_from IS NOT NULL AND paused_until > paused_from AND paused_until <= paused_from + INTERVAL 90 DAY)`,
    )
    .addCheckConstraint('chk_series_no_shows', sql`consecutive_no_shows >= 0`)
    .addCheckConstraint('chk_series_created_by', sql`created_by_kind IN ('consumer', 'staff')`)
    .execute();
  await db.schema.createIndex('sched_series_cons_idx').on('scheduling_series').columns(['business_id', 'consumer_id', 'state']).execute();
  await db.schema.createIndex('sched_series_branch_idx').on('scheduling_series').columns(['branch_id', 'state']).execute();

  await db.schema
    .createTable('scheduling_series_rule_version')
    .addColumn('rule_version_id', id, (c) => c.primaryKey())
    .addColumn('series_id', id, (c) => c.notNull())
    .addColumn('valid_from_sequence', 'integer', (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('professional_id', id)
    .addColumn('anchor_date', 'date', (c) => c.notNull())
    .addColumn('local_time', 'char(5)', (c) => c.notNull())
    .addColumn('weekday', 'integer', (c) => c.notNull())
    .addColumn('frequency', 'varchar(32)', (c) => c.notNull())
    .addColumn('month_position', 'varchar(4)')
    .addColumn('ends', 'varchar(16)', (c) => c.notNull())
    .addColumn('end_value', 'varchar(10)')
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addForeignKeyConstraint('sched_series_rv_series_fk', ['series_id'], 'scheduling_series', ['series_id'])
    .addCheckConstraint('chk_series_rv_item', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('chk_series_rv_weekday', sql`weekday BETWEEN 1 AND 7`)
    .addCheckConstraint(
      'chk_series_rv_freq',
      sql`frequency IN ('weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position')`,
    )
    .addCheckConstraint(
      'chk_series_rv_pos',
      sql`(frequency = 'monthly_by_weekday_position') = (month_position IS NOT NULL) AND (month_position IS NULL OR month_position IN ('1', '2', '3', '4', 'last'))`,
    )
    .addCheckConstraint('chk_series_rv_ends', sql`ends IN ('after_n', 'on_date', 'never')`)
    .addCheckConstraint('chk_series_rv_end_value', sql`(ends = 'never') = (end_value IS NULL)`)
    .addCheckConstraint('chk_series_rv_from', sql`valid_from_sequence >= 1`)
    .execute();

  await db.schema
    .createTable('scheduling_series_occurrence')
    .addColumn('series_id', id, (c) => c.notNull())
    .addColumn('sequence', 'integer', (c) => c.notNull())
    .addColumn('rule_version_id', id, (c) => c.notNull())
    .addColumn('planned_start', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull().defaultTo('planned'))
    .addColumn('appointment_id', id)
    .addColumn('has_own_time', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('conflict_alternatives', 'json')
    .addColumn('conflict_deadline', dt)
    .addColumn('skip_reason', 'varchar(24)')
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('sched_series_occ_pk', ['series_id', 'sequence'])
    .addForeignKeyConstraint('sched_series_occ_series_fk', ['series_id'], 'scheduling_series', ['series_id'])
    .addForeignKeyConstraint('sched_series_occ_rv_fk', ['rule_version_id'], 'scheduling_series_rule_version', ['rule_version_id'])
    .addUniqueConstraint('sched_series_occ_appt_uq', ['appointment_id'])
    .addCheckConstraint('chk_series_occ_state', sql`state IN ('planned', 'materialized', 'in_conflict', 'skipped')`)
    .addCheckConstraint('chk_series_occ_skip', sql`skip_reason IS NULL OR skip_reason IN ('pause', 'conflict_unresolved', 'no_show_pause')`)
    .addCheckConstraint('chk_series_occ_skip_state', sql`(state = 'skipped') = (skip_reason IS NOT NULL)`)
    .addCheckConstraint('chk_series_occ_appt', sql`state <> 'materialized' OR appointment_id IS NOT NULL`)
    .addCheckConstraint('chk_series_occ_seq', sql`sequence >= 1`)
    .execute();
  // Sem unicidade por sequência: mudar de novo a partir da mesma sequência grava outra versão (append-only),
  // e vale a mais nova (`versionFor`).
  await db.schema.createIndex('sched_series_rv_from_idx').on('scheduling_series_rule_version').columns(['series_id', 'valid_from_sequence', 'created_at']).execute();
  await db.schema.createIndex('sched_series_occ_start_idx').on('scheduling_series_occurrence').columns(['state', 'planned_start']).execute();

  await db.schema
    .createTable('scheduling_series_change')
    .addColumn('change_id', id, (c) => c.primaryKey())
    .addColumn('series_id', id, (c) => c.notNull())
    .addColumn('actor', id)
    .addColumn('actor_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('scope', 'varchar(24)')
    .addColumn('from_sequence', 'integer')
    .addColumn('previous_rule_version_id', id)
    .addColumn('new_rule_version_id', id)
    .addColumn('kind', 'varchar(32)', (c) => c.notNull())
    .addColumn('at', dt, (c) => c.notNull().defaultTo(now))
    .addForeignKeyConstraint('sched_series_chg_series_fk', ['series_id'], 'scheduling_series', ['series_id'])
    .addCheckConstraint('chk_series_chg_scope', sql`scope IS NULL OR scope IN ('this', 'this_and_following', 'whole_series')`)
    .addCheckConstraint(
      'chk_series_chg_kind',
      sql`kind IN ('create', 'reschedule', 'cancel', 'pause', 'resume', 'transfer_professional', 'end', 'change_payment', 'choose_alternative', 'pause_for_no_shows', 'await_payment')`,
    )
    .addCheckConstraint('chk_series_chg_actor', sql`actor_kind IN ('consumer', 'staff', 'system')`)
    .execute();
  await db.schema.createIndex('sched_series_chg_series_idx').on('scheduling_series_change').columns(['series_id', 'at']).execute();

  await db.schema
    .createTable('scheduling_series_settings')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('consumer_create_allowed', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('no_show_pause_threshold', 'integer', (c) => c.notNull().defaultTo(2))
    .addColumn('updated_by', id)
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('chk_series_set_ns', sql`no_show_pause_threshold BETWEEN 1 AND 5`)
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_series_settings').ifExists().execute();
  await db.schema.dropTable('scheduling_series_change').ifExists().execute();
  await db.schema.dropTable('scheduling_series_occurrence').ifExists().execute();
  await db.schema.dropTable('scheduling_series_rule_version').ifExists().execute();
  await db.schema.dropTable('scheduling_series').ifExists().execute();
}

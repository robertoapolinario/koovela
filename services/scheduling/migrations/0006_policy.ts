import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const appendOnly = ['scheduling_policy_acceptance'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_policy')
    .addColumn('policy_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull().unique())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .execute();

  await db.schema
    .createTable('scheduling_policy_version')
    .addColumn('policy_version_id', id, (c) => c.primaryKey())
    .addColumn('policy_id', id, (c) => c.notNull())
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('free_cancel_hours', 'integer', (c) => c.notNull())
    .addColumn('free_reschedule_hours', 'integer', (c) => c.notNull())
    .addColumn('reschedule_limit', 'integer')
    .addColumn('late_cancel_fee_pct', 'integer', (c) => c.notNull())
    .addColumn('no_show_fee_pct', 'integer', (c) => c.notNull())
    .addColumn('grace_minutes', 'integer', (c) => c.notNull().defaultTo(15))
    .addColumn('block_app_cancel_outside_window', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('fee_form', 'varchar(40)', (c) => c.notNull())
    .addColumn('deposit_kind', 'varchar(16)', (c) => c.notNull().defaultTo('percent'))
    .addColumn('deposit_value', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('deposit_payment_minutes', 'integer', (c) => c.notNull().defaultTo(10))
    .addColumn('require_deposit_after_no_shows', 'integer')
    .addColumn('display_text', 'text', (c) => c.notNull())
    .addColumn('display_text_sha256', 'char(64)', (c) => c.notNull())
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('status', 'varchar(16)', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addForeignKeyConstraint('sched_pol_ver_pol_fk', ['policy_id'], 'scheduling_policy', ['policy_id'])
    .addUniqueConstraint('sched_pol_ver_num_uq', ['policy_id', 'number'])
    .addCheckConstraint('chk_pol_free_cancel', sql`free_cancel_hours BETWEEN 0 AND 168`)
    .addCheckConstraint('chk_pol_free_resched', sql`free_reschedule_hours BETWEEN 0 AND 168`)
    .addCheckConstraint('chk_pol_resched_lim', sql`reschedule_limit IS NULL OR reschedule_limit BETWEEN 0 AND 5`)
    .addCheckConstraint('chk_pol_late_pct', sql`late_cancel_fee_pct BETWEEN 0 AND 100`)
    .addCheckConstraint('chk_pol_noshow_pct', sql`no_show_fee_pct BETWEEN 0 AND 100`)
    .addCheckConstraint('chk_pol_grace', sql`grace_minutes BETWEEN 5 AND 60`)
    .addCheckConstraint(
      'chk_pol_fee_form',
      sql`fee_form IN ('retain_deposit', 'retain_deposit_and_charge_card', 'record_only')`,
    )
    .addCheckConstraint('chk_pol_dep_kind', sql`deposit_kind IN ('percent', 'fixed')`)
    .addCheckConstraint('chk_pol_dep_val', sql`deposit_value >= 0`)
    .addCheckConstraint('chk_pol_dep_min', sql`deposit_payment_minutes BETWEEN 5 AND 30`)
    .addCheckConstraint(
      'chk_pol_req_dep_ns',
      sql`require_deposit_after_no_shows IS NULL OR require_deposit_after_no_shows BETWEEN 1 AND 5`,
    )
    .addCheckConstraint('chk_pol_status', sql`status IN ('scheduled', 'active', 'superseded')`)
    .execute();

  await db.schema
    .createTable('scheduling_policy_service_deposit_mode')
    .addColumn('policy_version_id', id, (c) => c.notNull())
    .addColumn('service_id', id, (c) => c.notNull())
    .addColumn('mode', 'varchar(32)', (c) => c.notNull())
    .addPrimaryKeyConstraint('sched_pol_svc_dep_pk', ['policy_version_id', 'service_id'])
    .addForeignKeyConstraint(
      'sched_pol_svc_dep_ver_fk',
      ['policy_version_id'],
      'scheduling_policy_version',
      ['policy_version_id'],
    )
    .addCheckConstraint('chk_pol_svc_dep_mode', sql`mode IN ('none', 'all', 'new_or_recent_no_show')`)
    .execute();

  await db.schema
    .createTable('scheduling_policy_exception')
    .addColumn('policy_version_id', id, (c) => c.notNull())
    .addColumn('target_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('target_id', id, (c) => c.notNull())
    .addColumn('scope', 'varchar(16)', (c) => c.notNull())
    .addPrimaryKeyConstraint('sched_pol_exc_pk', ['policy_version_id', 'target_kind', 'target_id'])
    .addForeignKeyConstraint(
      'sched_pol_exc_ver_fk',
      ['policy_version_id'],
      'scheduling_policy_version',
      ['policy_version_id'],
    )
    .addCheckConstraint('chk_pol_exc_kind', sql`target_kind IN ('service', 'consumer')`)
    .addCheckConstraint('chk_pol_exc_scope', sql`scope IN ('fee', 'deposit', 'both')`)
    .execute();

  await db.schema
    .createTable('scheduling_policy_acceptance')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('policy_version_id', id, (c) => c.notNull())
    .addColumn('text_sha256', 'char(64)', (c) => c.notNull())
    .addColumn('ip', 'varchar(64)')
    .addColumn('device', 'varchar(255)')
    .addColumn('accepted_at', dt, (c) => c.notNull())
    .addColumn('channel', 'varchar(24)', (c) => c.notNull())
    .addColumn('staff_id', id)
    .addForeignKeyConstraint(
      'sched_pol_acc_ver_fk',
      ['policy_version_id'],
      'scheduling_policy_version',
      ['policy_version_id'],
    )
    .addCheckConstraint('chk_pol_acc_chan', sql`channel IN ('consumer', 'staff_informed')`)
    .execute();

  await db.schema
    .createTable('scheduling_policy_fee')
    .addColumn('fee_id', id, (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(24)', (c) => c.notNull())
    .addColumn('amount_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('form', 'varchar(40)', (c) => c.notNull())
    .addColumn('state', 'varchar(24)', (c) => c.notNull())
    .addColumn('reason', 'varchar(500)')
    .addColumn('decided_by', id)
    .addColumn('decided_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('chk_pol_fee_kind', sql`kind IN ('late_cancel', 'no_show')`)
    .addCheckConstraint(
      'chk_pol_fee_state',
      sql`state IN ('applied', 'suspended', 'charged', 'reverted', 'waived')`,
    )
    .execute();

  await db.schema
    .createTable('scheduling_no_show_counter')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('last_dates', 'json', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addPrimaryKeyConstraint('sched_ns_cnt_pk', ['business_id', 'consumer_id'])
    .execute();

  await db.schema
    .createTable('scheduling_policy_dispute')
    .addColumn('dispute_id', id, (c) => c.primaryKey())
    .addColumn('fee_id', id)
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(24)', (c) => c.notNull())
    .addColumn('text', 'varchar(500)', (c) => c.notNull())
    .addColumn('opened_at', dt, (c) => c.notNull())
    .addColumn('due_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(24)', (c) => c.notNull())
    .addColumn('response', 'varchar(500)')
    .addColumn('decided_by', id)
    .addColumn('decided_at', dt)
    .addCheckConstraint('chk_pol_disp_kind', sql`kind IN ('fee', 'not_served')`)
    .addCheckConstraint('chk_pol_disp_state', sql`state IN ('open', 'accepted', 'rejected', 'auto_accepted')`)
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_policy_dispute').ifExists().execute();
  await db.schema.dropTable('scheduling_no_show_counter').ifExists().execute();
  await db.schema.dropTable('scheduling_policy_fee').ifExists().execute();
  await db.schema.dropTable('scheduling_policy_acceptance').ifExists().execute();
  await db.schema.dropTable('scheduling_policy_exception').ifExists().execute();
  await db.schema.dropTable('scheduling_policy_service_deposit_mode').ifExists().execute();
  await db.schema.dropTable('scheduling_policy_version').ifExists().execute();
  await db.schema.dropTable('scheduling_policy').ifExists().execute();
}

import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Schema do tenant da spec 007 (data-model.md): profissionais, vínculos e histórico append-only,
 * serviços habilitados e overrides por profissional, escalas semanais com intervalos locais,
 * folgas/bloqueios em UTC, trocas de turno, configurações e regras versionadas de comissão,
 * extrato de comissão, projeções locais de negócio/filial/horários e outbox/inbox do domínio.
 */
export const phase = 'expand';
export const appendOnly = ['workforce_engagement_history', 'workforce_inbox'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('workforce_business_ref')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('slug', 'varchar(50)', (c) => c.notNull())
    .addColumn('vertical_code', 'varchar(48)', (c) => c.notNull())
    .addColumn('cluster', 'varchar(24)', (c) => c.notNull().defaultTo('A'))
    .addColumn('health_restrictions', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('price_display', 'varchar(8)', (c) => c.notNull())
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_biz_ref_price_ck', sql`price_display IN ('public', 'never')`)
    .execute();

  await db.schema
    .createTable('workforce_branch_ref')
    .addColumn('branch_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('slug', 'varchar(50)')
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull().defaultTo('America/Sao_Paulo'))
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('wf_branch_ref_biz_idx').on('workforce_branch_ref').column('business_id').execute();

  await db.schema
    .createTable('workforce_branch_hours_view')
    .addColumn('branch_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('weekly_json', 'json', (c) => c.notNull())
    .addColumn('exceptions_json', 'json', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('workforce_professional')
    .addColumn('professional_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('person_id', id)
    .addColumn('display_name', 'varchar(80)', (c) => c.notNull())
    .addColumn('bio', 'varchar(600)')
    .addColumn('specialties', 'json', (c) => c.notNull())
    .addColumn('photo_media_id', id)
    .addColumn('photo_url', 'varchar(512)')
    .addColumn('image_consent_at', dt)
    .addColumn('council', 'varchar(24)')
    .addColumn('registration_number', 'varchar(32)')
    .addColumn('registration_uf', 'char(2)')
    .addColumn('state', 'varchar(10)', (c) => c.notNull().defaultTo('active'))
    .addColumn('recipient_state', 'varchar(16)', (c) => c.notNull().defaultTo('pending'))
    .addColumn('used', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_pro_name_ck', sql`CHAR_LENGTH(display_name) BETWEEN 1 AND 80`)
    .addCheckConstraint('wf_pro_state_ck', sql`state IN ('active', 'ended')`)
    .addCheckConstraint('wf_pro_rec_ck', sql`recipient_state IN ('pending', 'active', 'split_risk')`)
    .execute();
  await db.schema.createIndex('wf_pro_biz_idx').on('workforce_professional').columns(['business_id', 'state']).execute();
  await db.schema.createIndex('wf_pro_person_idx').on('workforce_professional').column('person_id').execute();

  await db.schema
    .createTable('workforce_engagement')
    .addColumn('engagement_id', id, (c) => c.primaryKey())
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id'))
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(20)', (c) => c.notNull())
    .addColumn('start_date', 'date', (c) => c.notNull())
    .addColumn('end_date', 'date')
    .addColumn('state', 'varchar(10)', (c) => c.notNull().defaultTo('active'))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_eng_kind_ck', sql`kind IN ('clt', 'pj', 'commissioned', 'station_lessee')`)
    .addCheckConstraint('wf_eng_state_ck', sql`state IN ('active', 'ended')`)
    .execute();
  await db.schema.createIndex('wf_eng_pro_idx').on('workforce_engagement').columns(['professional_id', 'state']).execute();

  await db.schema
    .createTable('workforce_engagement_history')
    .addColumn('history_id', id, (c) => c.primaryKey())
    .addColumn('engagement_id', id, (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(20)', (c) => c.notNull())
    .addColumn('effective_from', 'date', (c) => c.notNull())
    .addColumn('effective_to', 'date')
    .addColumn('changed_by', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('wf_eng_hist_pro_idx').on('workforce_engagement_history').columns(['professional_id', 'effective_from']).execute();

  await db.schema
    .createTable('workforce_professional_branch')
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id').onDelete('cascade'))
    .addColumn('branch_id', id, (c) => c.notNull())
    .addPrimaryKeyConstraint('wf_pro_branch_pk', ['professional_id', 'branch_id'])
    .execute();
  await db.schema.createIndex('wf_pro_branch_br_idx').on('workforce_professional_branch').column('branch_id').execute();

  await db.schema
    .createTable('workforce_professional_service')
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id').onDelete('cascade'))
    .addColumn('item_kind', 'varchar(10)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('duration_min', 'integer')
    .addColumn('price_cents', 'bigint')
    .addColumn('currency', 'char(3)')
    .addColumn('valid_from', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('wf_pro_svc_pk', ['professional_id', 'item_kind', 'item_id'])
    .addCheckConstraint('wf_pro_svc_kind_ck', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('wf_pro_svc_dur_ck', sql`duration_min IS NULL OR duration_min BETWEEN 5 AND 600`)
    .addCheckConstraint('wf_pro_svc_price_ck', sql`price_cents IS NULL OR price_cents >= 0`)
    .execute();

  await db.schema
    .createTable('workforce_schedule')
    .addColumn('schedule_id', id, (c) => c.primaryKey())
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id').onDelete('cascade'))
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('valid_from', 'date', (c) => c.notNull())
    .addColumn('valid_to', 'date')
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('wf_sched_pro_br_idx').on('workforce_schedule').columns(['professional_id', 'branch_id', 'valid_from']).execute();

  await db.schema
    .createTable('workforce_schedule_interval')
    .addColumn('interval_id', id, (c) => c.primaryKey())
    .addColumn('schedule_id', id, (c) => c.notNull().references('workforce_schedule.schedule_id').onDelete('cascade'))
    .addColumn('weekday', 'integer', (c) => c.notNull())
    .addColumn('start_local', 'time', (c) => c.notNull())
    .addColumn('end_local', 'time', (c) => c.notNull())
    .addCheckConstraint('wf_sched_int_day_ck', sql`weekday BETWEEN 1 AND 7`)
    .addCheckConstraint('wf_sched_int_range_ck', sql`start_local < end_local`)
    .execute();
  await db.schema.createIndex('wf_sched_int_sched_idx').on('workforce_schedule_interval').columns(['schedule_id', 'weekday']).execute();

  await db.schema
    .createTable('workforce_time_off')
    .addColumn('time_off_id', id, (c) => c.primaryKey())
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id').onDelete('cascade'))
    .addColumn('starts_at', dt, (c) => c.notNull())
    .addColumn('ends_at', dt, (c) => c.notNull())
    .addColumn('all_day', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('reason', 'varchar(200)')
    .addColumn('decision_reason', 'varchar(200)')
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('requested_by', id, (c) => c.notNull())
    .addColumn('decided_by', id)
    .addColumn('decided_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_to_kind_ck', sql`kind IN ('vacation', 'day_off', 'absence', 'block', 'other')`)
    .addCheckConstraint('wf_to_state_ck', sql`state IN ('requested', 'approved', 'rejected', 'expired', 'direct', 'canceled')`)
    .addCheckConstraint('wf_to_range_ck', sql`starts_at < ends_at`)
    .execute();
  await db.schema.createIndex('wf_to_pro_range_idx').on('workforce_time_off').columns(['professional_id', 'state', 'starts_at', 'ends_at']).execute();

  await db.schema
    .createTable('workforce_shift_swap')
    .addColumn('swap_id', id, (c) => c.primaryKey())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('proposer_id', id, (c) => c.notNull().references('workforce_professional.professional_id'))
    .addColumn('peer_id', id, (c) => c.notNull().references('workforce_professional.professional_id'))
    .addColumn('date_a', 'date', (c) => c.notNull())
    .addColumn('date_b', 'date', (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('decision_reason', 'varchar(200)')
    .addColumn('decided_by', id)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_swap_state_ck', sql`state IN ('proposed', 'peer_accepted', 'approved', 'rejected', 'canceled')`)
    .addCheckConstraint('wf_swap_diff_pro_ck', sql`proposer_id <> peer_id`)
    .execute();
  await db.schema.createIndex('wf_swap_br_idx').on('workforce_shift_swap').columns(['branch_id', 'state']).execute();

  await db.schema
    .createTable('workforce_commission_settings')
    .addColumn('settings_id', id, (c) => c.notNull())
    .addColumn('version_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('base', 'varchar(16)', (c) => c.notNull())
    .addColumn('deduct_payment_fees', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_comm_base_ck', sql`base IN ('full', 'discounted')`)
    .execute();
  await db.schema.createIndex('wf_comm_set_biz_idx').on('workforce_commission_settings').columns(['business_id', 'valid_from']).execute();

  await db.schema
    .createTable('workforce_commission_rule')
    .addColumn('rule_id', id, (c) => c.notNull())
    .addColumn('version_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('level', 'varchar(24)', (c) => c.notNull())
    .addColumn('professional_id', id)
    .addColumn('service_id', id)
    .addColumn('rate_bps', 'integer', (c) => c.notNull())
    .addColumn('owner_share_bps', 'integer')
    .addColumn('floor_cents', 'bigint')
    .addColumn('cap_cents', 'bigint')
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('valid_to', dt)
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_rule_lvl_ck', sql`level IN ('business', 'professional', 'service', 'professional_service')`)
    .addCheckConstraint('wf_rule_rate_ck', sql`rate_bps BETWEEN 0 AND 10000`)
    .addCheckConstraint('wf_rule_owner_ck', sql`owner_share_bps IS NULL OR owner_share_bps BETWEEN 0 AND 10000`)
    .execute();
  await db.schema.createIndex('wf_rule_biz_idx').on('workforce_commission_rule').columns(['business_id', 'level', 'valid_from']).execute();

  await db.schema
    .createTable('workforce_commission_entry')
    .addColumn('entry_id', id, (c) => c.primaryKey())
    .addColumn('professional_id', id, (c) => c.notNull().references('workforce_professional.professional_id'))
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('appointment_id', id)
    .addColumn('service_id', id)
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('status', 'varchar(16)', (c) => c.notNull())
    .addColumn('base_cents', 'bigint')
    .addColumn('amount_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('rate_bps', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('rule_version_id', id)
    .addColumn('settings_version_id', id)
    .addColumn('reason', 'varchar(200)')
    .addColumn('occurred_at', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('wf_entry_kind_ck', sql`kind IN ('earning', 'adjustment', 'reversal')`)
    .addCheckConstraint('wf_entry_status_ck', sql`status IN ('estimated', 'confirmed', 'reversed')`)
    .execute();
  await db.schema.createIndex('wf_entry_pro_occ_idx').on('workforce_commission_entry').columns(['professional_id', 'occurred_at']).execute();

  await createOutboxTables(db, 'workforce');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'workforce');
  await db.schema.dropTable('workforce_commission_entry').ifExists().execute();
  await db.schema.dropTable('workforce_commission_rule').ifExists().execute();
  await db.schema.dropTable('workforce_commission_settings').ifExists().execute();
  await db.schema.dropTable('workforce_shift_swap').ifExists().execute();
  await db.schema.dropTable('workforce_time_off').ifExists().execute();
  await db.schema.dropTable('workforce_schedule_interval').ifExists().execute();
  await db.schema.dropTable('workforce_schedule').ifExists().execute();
  await db.schema.dropTable('workforce_professional_service').ifExists().execute();
  await db.schema.dropTable('workforce_professional_branch').ifExists().execute();
  await db.schema.dropTable('workforce_engagement_history').ifExists().execute();
  await db.schema.dropTable('workforce_engagement').ifExists().execute();
  await db.schema.dropTable('workforce_professional').ifExists().execute();
  await db.schema.dropTable('workforce_branch_hours_view').ifExists().execute();
  await db.schema.dropTable('workforce_branch_ref').ifExists().execute();
  await db.schema.dropTable('workforce_business_ref').ifExists().execute();
}

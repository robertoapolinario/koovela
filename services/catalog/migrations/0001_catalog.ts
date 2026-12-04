import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Schema do tenant da spec 006 (T006; data-model.md): grupos, serviços, versões imutáveis,
 * disponibilidade e preços por filial, combos com etapas e rateio, pacotes de sessões, projeções
 * locais do `tenancy` (`catalog_business_ref`, `catalog_branch_ref`) e outbox/inbox do domínio.
 */
export const phase = 'expand';
export const appendOnly = ['catalog_inbox'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('catalog_business_ref')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('slug', 'varchar(50)', (c) => c.notNull())
    .addColumn('vertical_code', 'varchar(48)', (c) => c.notNull())
    .addColumn('price_display', 'varchar(8)', (c) => c.notNull())
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_business_ref_price_ck', sql`price_display IN ('public', 'never')`)
    .execute();

  await db.schema
    .createTable('catalog_branch_ref')
    .addColumn('branch_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('slug', 'varchar(50)')
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('catalog_branch_ref_business_idx').on('catalog_branch_ref').column('business_id').execute();

  // data-model.md `catalog_service_group.*`
  await db.schema
    .createTable('catalog_service_group')
    .addColumn('group_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('position', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_service_group_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('catalog_service_group_pos_ck', sql`position >= 0`)
    .execute();
  await db.schema.createIndex('catalog_service_group_biz_idx').on('catalog_service_group').columns(['business_id', 'position']).execute();

  // data-model.md `catalog_service.*`
  await db.schema
    .createTable('catalog_service')
    .addColumn('service_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('group_id', id, (c) => c.references('catalog_service_group.group_id'))
    .addColumn('position', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('description', 'varchar(1000)', (c) => c.notNull().defaultTo(''))
    .addColumn('visibility', 'varchar(10)', (c) => c.notNull().defaultTo('public'))
    .addColumn('all_branches', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('state', 'varchar(10)', (c) => c.notNull().defaultTo('active'))
    .addColumn('photo_media_ids', 'json', (c) => c.notNull())
    .addColumn('photo_media_urls', 'json', (c) => c.notNull())
    .addColumn('service_location_mode', 'varchar(16)', (c) => c.notNull().defaultTo('on_premises'))
    .addColumn('quote_mode', 'varchar(12)', (c) => c.notNull().defaultTo('none'))
    .addColumn('duration_rule', 'json')
    .addColumn('accepted_subject', 'varchar(16)', (c) => c.notNull().defaultTo('self'))
    .addColumn('used', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_service_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('catalog_service_vis_ck', sql`visibility IN ('public', 'internal')`)
    .addCheckConstraint('catalog_service_state_ck', sql`state IN ('active', 'inactive', 'archived')`)
    .addCheckConstraint('catalog_service_loc_ck', sql`service_location_mode IN ('on_premises', 'at_customer', 'both')`)
    .addCheckConstraint('catalog_service_quote_ck', sql`quote_mode IN ('none', 'optional')`)
    .addCheckConstraint('catalog_service_subj_ck', sql`accepted_subject IN ('self', 'dependent', 'pet')`)
    .execute();
  await db.schema.createIndex('catalog_service_biz_idx').on('catalog_service').columns(['business_id', 'state', 'position']).execute();

  // data-model.md `catalog_service_version.*` (imutável)
  await db.schema
    .createTable('catalog_service_version')
    .addColumn('service_version_id', id, (c) => c.primaryKey())
    .addColumn('service_id', id, (c) => c.notNull().references('catalog_service.service_id'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('duration_min', 'integer', (c) => c.notNull())
    .addColumn('prep_min', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('cleanup_min', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('price_kind', 'varchar(8)', (c) => c.notNull())
    .addColumn('amount_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('status', 'varchar(12)', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('catalog_service_version_num_uq', ['service_id', 'number'])
    .addCheckConstraint('catalog_service_version_num_ck', sql`number >= 1`)
    .addCheckConstraint('catalog_service_version_dur_ck', sql`duration_min BETWEEN 5 AND 720 AND duration_min % 5 = 0`)
    .addCheckConstraint('catalog_service_version_prep_ck', sql`prep_min BETWEEN 0 AND 120 AND prep_min % 5 = 0`)
    .addCheckConstraint('catalog_service_version_clean_ck', sql`cleanup_min BETWEEN 0 AND 120 AND cleanup_min % 5 = 0`)
    .addCheckConstraint('catalog_service_version_pkind_ck', sql`price_kind IN ('fixed', 'from')`)
    .addCheckConstraint('catalog_service_version_amt_ck', sql`amount_cents >= 0 AND currency = 'BRL'`)
    .addCheckConstraint('catalog_service_version_status_ck', sql`status IN ('scheduled', 'current', 'superseded', 'replaced')`)
    .execute();
  await db.schema.createIndex('catalog_service_version_vf_idx').on('catalog_service_version').columns(['service_id', 'valid_from']).execute();
  await db.schema.createIndex('catalog_service_version_sched_idx').on('catalog_service_version').columns(['status', 'valid_from']).execute();

  // data-model.md `catalog_service_branch.*`
  await db.schema
    .createTable('catalog_service_branch')
    .addColumn('service_id', id, (c) => c.notNull().references('catalog_service.service_id'))
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('available', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('catalog_service_branch_pk', ['service_id', 'branch_id'])
    .execute();

  // data-model.md `catalog_branch_price_version.*` (imutável; amount_cents NULL = remove override e volta ao padrão)
  await db.schema
    .createTable('catalog_branch_price_version')
    .addColumn('version_id', id, (c) => c.primaryKey())
    .addColumn('service_id', id, (c) => c.notNull().references('catalog_service.service_id'))
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('amount_cents', 'bigint')
    .addColumn('currency', 'char(3)')
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('status', 'varchar(12)', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('catalog_branch_price_version_num_uq', ['service_id', 'branch_id', 'number'])
    .addCheckConstraint('catalog_branch_price_amt_ck', sql`(amount_cents IS NULL AND currency IS NULL) OR (amount_cents >= 0 AND currency = 'BRL')`)
    .addCheckConstraint('catalog_branch_price_status_ck', sql`status IN ('scheduled', 'current', 'superseded', 'replaced')`)
    .execute();
  await db.schema.createIndex('catalog_branch_price_vf_idx').on('catalog_branch_price_version').columns(['service_id', 'branch_id', 'valid_from']).execute();
  await db.schema.createIndex('catalog_branch_price_sched_idx').on('catalog_branch_price_version').columns(['status', 'valid_from']).execute();

  // data-model.md `catalog_combo.*`
  await db.schema
    .createTable('catalog_combo')
    .addColumn('combo_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('visibility', 'varchar(10)', (c) => c.notNull().defaultTo('public'))
    .addColumn('professional_rule', 'varchar(16)', (c) => c.notNull().defaultTo('same_for_all'))
    .addColumn('state', 'varchar(10)', (c) => c.notNull().defaultTo('active'))
    .addColumn('used', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_combo_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('catalog_combo_vis_ck', sql`visibility IN ('public', 'internal')`)
    .addCheckConstraint('catalog_combo_prof_ck', sql`professional_rule IN ('same_for_all', 'per_step')`)
    .addCheckConstraint('catalog_combo_state_ck', sql`state IN ('active', 'inactive', 'archived')`)
    .execute();
  await db.schema.createIndex('catalog_combo_biz_idx').on('catalog_combo').columns(['business_id', 'state']).execute();

  // data-model.md `catalog_combo_version.*` (imutável)
  await db.schema
    .createTable('catalog_combo_version')
    .addColumn('combo_version_id', id, (c) => c.primaryKey())
    .addColumn('combo_id', id, (c) => c.notNull().references('catalog_combo.combo_id'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('amount_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('gap_min', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('status', 'varchar(12)', (c) => c.notNull())
    .addColumn('sum_single_cents', 'bigint', (c) => c.notNull())
    .addColumn('discount_cents', 'bigint', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('catalog_combo_version_num_uq', ['combo_id', 'number'])
    .addCheckConstraint('catalog_combo_version_num_ck', sql`number >= 1`)
    .addCheckConstraint('catalog_combo_version_amt_ck', sql`amount_cents >= 0 AND currency = 'BRL' AND amount_cents <= sum_single_cents`)
    .addCheckConstraint('catalog_combo_version_disc_ck', sql`discount_cents >= 0`)
    .addCheckConstraint('catalog_combo_version_gap_ck', sql`gap_min BETWEEN 0 AND 15`)
    .addCheckConstraint('catalog_combo_version_status_ck', sql`status IN ('scheduled', 'current', 'superseded', 'replaced')`)
    .execute();
  await db.schema.createIndex('catalog_combo_version_sched_idx').on('catalog_combo_version').columns(['status', 'valid_from']).execute();

  // data-model.md `catalog_combo_step.*`
  await db.schema
    .createTable('catalog_combo_step')
    .addColumn('combo_version_id', id, (c) => c.notNull().references('catalog_combo_version.combo_version_id'))
    .addColumn('position', 'integer', (c) => c.notNull())
    .addColumn('service_id', id, (c) => c.notNull().references('catalog_service.service_id'))
    .addColumn('service_version_id', id, (c) => c.notNull().references('catalog_service_version.service_version_id'))
    .addColumn('discount_share_cents', 'bigint', (c) => c.notNull())
    .addPrimaryKeyConstraint('catalog_combo_step_pk', ['combo_version_id', 'position'])
    .addCheckConstraint('catalog_combo_step_pos_ck', sql`position BETWEEN 1 AND 5`)
    .addCheckConstraint('catalog_combo_step_share_ck', sql`discount_share_cents >= 0`)
    .execute();

  // data-model.md `catalog_combo_step_candidate.*` (latente, fase 2 D34)
  await db.schema
    .createTable('catalog_combo_step_candidate')
    .addColumn('combo_version_id', id, (c) => c.notNull().references('catalog_combo_version.combo_version_id'))
    .addColumn('position', 'integer', (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addPrimaryKeyConstraint('catalog_combo_step_candidate_pk', ['combo_version_id', 'position', 'professional_id'])
    .execute();

  // data-model.md `catalog_package.*`
  await db.schema
    .createTable('catalog_package')
    .addColumn('package_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('item_kind', 'varchar(8)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('visibility', 'varchar(10)', (c) => c.notNull().defaultTo('public'))
    .addColumn('sell_channel', 'varchar(24)', (c) => c.notNull())
    .addColumn('state', 'varchar(10)', (c) => c.notNull().defaultTo('active'))
    .addColumn('used', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_package_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('catalog_package_kind_ck', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('catalog_package_vis_ck', sql`visibility IN ('public', 'internal')`)
    .addCheckConstraint('catalog_package_chan_ck', sql`sell_channel IN ('online_and_on_site', 'on_site_only')`)
    .addCheckConstraint('catalog_package_state_ck', sql`state IN ('active', 'inactive', 'archived')`)
    .execute();
  await db.schema.createIndex('catalog_package_biz_idx').on('catalog_package').columns(['business_id', 'state']).execute();

  // data-model.md `catalog_package_version.*` (imutável)
  await db.schema
    .createTable('catalog_package_version')
    .addColumn('package_version_id', id, (c) => c.primaryKey())
    .addColumn('package_id', id, (c) => c.notNull().references('catalog_package.package_id'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('sessions', 'integer', (c) => c.notNull())
    .addColumn('amount_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('validity_days', 'integer', (c) => c.notNull())
    .addColumn('scope', 'varchar(20)', (c) => c.notNull())
    .addColumn('refund_rule', 'varchar(24)', (c) => c.notNull())
    .addColumn('refund_fee_cents', 'bigint')
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('status', 'varchar(12)', (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('catalog_package_version_num_uq', ['package_id', 'number'])
    .addCheckConstraint('catalog_package_version_num_ck', sql`number >= 1`)
    .addCheckConstraint('catalog_package_version_sess_ck', sql`sessions BETWEEN 2 AND 50`)
    .addCheckConstraint('catalog_package_version_amt_ck', sql`amount_cents >= 0 AND currency = 'BRL'`)
    .addCheckConstraint('catalog_package_version_val_ck', sql`validity_days BETWEEN 30 AND 730`)
    .addCheckConstraint('catalog_package_version_scope_ck', sql`scope IN ('purchase_branch', 'all_branches')`)
    .addCheckConstraint('catalog_package_version_refund_ck', sql`refund_rule IN ('none', 'proportional_unused', 'proportional_minus_fee')`)
    .addCheckConstraint('catalog_package_version_fee_ck', sql`refund_fee_cents IS NULL OR refund_fee_cents >= 0`)
    .addCheckConstraint('catalog_package_version_status_ck', sql`status IN ('scheduled', 'current', 'superseded', 'replaced')`)
    .execute();
  await db.schema.createIndex('catalog_package_version_sched_idx').on('catalog_package_version').columns(['status', 'valid_from']).execute();

  await createOutboxTables(db, 'catalog');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'catalog');
  for (const t of [
    'catalog_package_version',
    'catalog_package',
    'catalog_combo_step_candidate',
    'catalog_combo_step',
    'catalog_combo_version',
    'catalog_combo',
    'catalog_branch_price_version',
    'catalog_service_branch',
    'catalog_service_version',
    'catalog_service',
    'catalog_service_group',
    'catalog_branch_ref',
    'catalog_business_ref',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

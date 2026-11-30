import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Schema do tenant (spec 005, T011; data-model.md §1): Cliente, negócios, filiais, horários,
 * exceções, aceites de termos (só inclusão), progresso do onboarding, prontidão, visitas diárias e o
 * outbox/inbox do `tenancy` dentro do schema do tenant (research R14). UUIDv7 em BINARY(16);
 * instantes em DATETIME(6) UTC; horário semanal em TIME local + fuso IANA da filial (research R8);
 * dinheiro em centavos BIGINT + moeda. 🔒 = envelope cifrado (`varchar(2048)`), 🔎 = HMAC.
 */
export const phase = 'expand';
export const appendOnly = ['tenancy_terms_acceptance', 'tenancy_inbox'];

const id = 'binary(16)';
const sealed = 'varchar(2048)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // data-model.md `tenancy_client_profile.*`
  await db.schema
    .createTable('tenancy_client_profile')
    .addColumn('tenant_id', id, (c) => c.primaryKey())
    .addColumn('person_type', 'varchar(12)')
    .addColumn('document', sealed)
    .addColumn('document_hmac', 'binary(32)')
    .addColumn('legal_name', 'varchar(160)')
    .addColumn('trade_name', 'varchar(160)')
    .addColumn('fiscal_address', sealed)
    .addColumn('onboarding_path', 'varchar(8)', (c) => c.notNull())
    .addColumn('acquisition_channel', 'varchar(12)', (c) => c.notNull().defaultTo('organic'))
    .addColumn('acquisition_ref', 'varchar(128)')
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('tenancy_client_profile_type_ck', sql`person_type IS NULL OR person_type IN ('individual', 'company')`)
    .addCheckConstraint('tenancy_client_profile_path_ck', sql`onboarding_path IN ('solo', 'network')`)
    .addCheckConstraint('tenancy_client_profile_channel_ck', sql`acquisition_channel IN ('organic', 'qr_link', 'partner', 'sales', 'paid_ads', 'other')`)
    .execute();

  // data-model.md `tenancy_business.*`
  await db.schema
    .createTable('tenancy_business')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('vertical_code', 'varchar(48)', (c) => c.notNull())
    .addColumn('slug', 'varchar(50)', (c) => c.notNull())
    .addColumn('description', 'varchar(1000)')
    .addColumn('logo_media_id', id)
    .addColumn('cover_media_id', id)
    .addColumn('media', 'json')
    .addColumn('geo_lat', sql`decimal(9,6)`)
    .addColumn('geo_lng', sql`decimal(9,6)`)
    .addColumn('price_display', 'varchar(8)', (c) => c.notNull())
    .addColumn('health_deposit_cents', 'bigint')
    .addColumn('health_deposit_currency', 'char(3)')
    .addColumn('payee_level', 'varchar(8)', (c) => c.notNull().defaultTo('business'))
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('published_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('tenancy_business_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('tenancy_business_state_ck', sql`state IN ('draft', 'published', 'unpublished')`)
    .addCheckConstraint('tenancy_business_price_ck', sql`price_display IN ('public', 'never')`)
    .addCheckConstraint('tenancy_business_payee_ck', sql`payee_level IN ('business', 'branch')`)
    .addCheckConstraint('tenancy_business_deposit_ck', sql`health_deposit_cents IS NULL OR (health_deposit_cents >= 0 AND health_deposit_currency = 'BRL')`)
    .execute();
  await db.schema.createIndex('tenancy_business_slug_uq').on('tenancy_business').column('slug').unique().execute();

  // data-model.md `tenancy_branch.*`
  await db.schema
    .createTable('tenancy_branch')
    .addColumn('branch_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull().references('tenancy_business.business_id'))
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('address', sealed)
    .addColumn('neighborhood', 'varchar(120)')
    .addColumn('city', 'varchar(120)')
    .addColumn('state_code', 'char(2)')
    .addColumn('geo_lat', sql`decimal(9,6)`)
    .addColumn('geo_lng', sql`decimal(9,6)`)
    .addColumn('public_geo_lat', sql`decimal(9,6)`)
    .addColumn('public_geo_lng', sql`decimal(9,6)`)
    .addColumn('address_visibility', 'varchar(16)', (c) => c.notNull().defaultTo('full'))
    .addColumn('accessibility', 'json')
    .addColumn('contact_phone', sealed)
    .addColumn('show_phone', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull().defaultTo('America/Sao_Paulo'))
    .addColumn('slug', 'varchar(50)')
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('cloned_from_branch_id', id)
    .addColumn('hours_version', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('tenancy_branch_state_ck', sql`state IN ('draft', 'active', 'paused', 'closed')`)
    .addCheckConstraint('tenancy_branch_visibility_ck', sql`address_visibility IN ('full', 'neighborhood')`)
    .addUniqueConstraint('tenancy_branch_slug_uq', ['business_id', 'slug'])
    .execute();

  // data-model.md `tenancy_opening_hours.*`
  await db.schema
    .createTable('tenancy_opening_hours')
    .addColumn('branch_id', id, (c) => c.notNull().references('tenancy_branch.branch_id'))
    .addColumn('weekday', 'smallint', (c) => c.notNull())
    .addColumn('start_local', 'time', (c) => c.notNull())
    .addColumn('end_local', 'time', (c) => c.notNull())
    .addPrimaryKeyConstraint('tenancy_opening_hours_pk', ['branch_id', 'weekday', 'start_local'])
    .addCheckConstraint('tenancy_opening_hours_weekday_ck', sql`weekday BETWEEN 1 AND 7`)
    .addCheckConstraint('tenancy_opening_hours_order_ck', sql`start_local < end_local`)
    .execute();

  // data-model.md `tenancy_hours_exception.*`
  await db.schema
    .createTable('tenancy_hours_exception')
    .addColumn('exception_id', id, (c) => c.primaryKey())
    .addColumn('branch_id', id, (c) => c.notNull().references('tenancy_branch.branch_id'))
    .addColumn('date', 'date', (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('intervals', 'json', (c) => c.notNull())
    .addColumn('source', 'varchar(20)', (c) => c.notNull())
    .addColumn('holiday_code', 'varchar(64)')
    .addColumn('confirmed', 'boolean', (c) => c.notNull())
    .addCheckConstraint('tenancy_hours_exception_kind_ck', sql`kind IN ('closed', 'special_hours')`)
    .addCheckConstraint('tenancy_hours_exception_source_ck', sql`source IN ('suggested_holiday', 'manual')`)
    .addUniqueConstraint('tenancy_hours_exception_day_uq', ['branch_id', 'date'])
    .execute();

  // data-model.md `tenancy_terms_acceptance.*` (append-only)
  await db.schema
    .createTable('tenancy_terms_acceptance')
    .addColumn('acceptance_id', id, (c) => c.primaryKey())
    .addColumn('document_type', 'varchar(8)', (c) => c.notNull())
    .addColumn('version', 'varchar(16)', (c) => c.notNull())
    .addColumn('document_sha256', 'char(64)', (c) => c.notNull())
    .addColumn('person_id', id, (c) => c.notNull())
    .addColumn('ip', sealed, (c) => c.notNull())
    .addColumn('device', sealed, (c) => c.notNull())
    .addColumn('accepted_at', dt, (c) => c.notNull())
    .addCheckConstraint('tenancy_terms_acceptance_type_ck', sql`document_type IN ('terms', 'privacy')`)
    .execute();
  await db.schema.createIndex('tenancy_terms_acceptance_doc_idx').on('tenancy_terms_acceptance').columns(['document_type', 'version']).execute();

  await db.schema
    .createTable('tenancy_onboarding_progress')
    .addColumn('tenant_id', id, (c) => c.primaryKey())
    .addColumn('path', 'varchar(8)', (c) => c.notNull())
    .addColumn('steps', 'json', (c) => c.notNull())
    .addColumn('current_step', 'varchar(24)', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('tenancy_publication_readiness')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('terms_ok', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('has_published_service', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('has_professional_with_hours', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('kyc_approved', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('subscription_state', 'varchar(12)', (c) => c.notNull().defaultTo('trial'))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  // data-model.md `tenancy_page_visit_daily.*`; `branch_key` = branch_id ou zeros (página do negócio).
  await db.schema
    .createTable('tenancy_page_visit_daily')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_key', id, (c) => c.notNull())
    .addColumn('source', 'varchar(8)', (c) => c.notNull())
    .addColumn('date', 'date', (c) => c.notNull())
    .addColumn('visits', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('tenancy_page_visit_daily_pk', ['business_id', 'branch_key', 'source', 'date'])
    .addCheckConstraint('tenancy_page_visit_daily_source_ck', sql`source IN ('link', 'qr', 'direct')`)
    .execute();

  // research R14: outbox e inbox no schema do tenant (eventos e auditoria na mesma transação).
  await createOutboxTables(db, 'tenancy');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'tenancy');
  for (const t of [
    'tenancy_page_visit_daily',
    'tenancy_publication_readiness',
    'tenancy_onboarding_progress',
    'tenancy_terms_acceptance',
    'tenancy_hours_exception',
    'tenancy_opening_hours',
    'tenancy_branch',
    'tenancy_business',
    'tenancy_client_profile',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

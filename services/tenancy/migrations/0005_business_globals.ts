import { sql, type Kysely } from 'kysely';
import { OFFENSIVE, RESERVED_ROUTES, VERTICALS } from '../seeds/verticals.ts';

/**
 * Espaço global da spec 005 (T010; data-model.md §2), em `koovela_platform`, dono `tenancy`:
 *   - `tenancy_slug_registry`: slug único na plataforma (PK = a constraint que resolve a corrida);
 *   - `tenancy_reserved_term`, `tenancy_vertical`, `tenancy_terms_document`;
 *   - `tenancy_setting`: faixa do sinal de saúde (DF v0.9 `[D48]`), SEM semente (PEN-08);
 *   - `tenancy_crypto_key`: anel de DEKs do `tenancy` para os campos 🔒 (documento, endereço, telefone);
 *   - `tenancy_onboarding`: pedido de onboarding enquanto o schema do tenant não existe (research R3:
 *     o negócio só pode ser criado no schema depois do provisionamento).
 * A semente das verticais e dos termos reservados entra aqui (T012), idempotente.
 */
export const phase = 'expand';
export const space = 'koovela_platform';
export const appendOnly: string[] = [];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // data-model.md `tenancy_slug_registry.*`
  await db.schema
    .createTable('tenancy_slug_registry')
    .addColumn('slug', 'varchar(50)', (c) => c.primaryKey())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull().defaultTo('business'))
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('business_id', id)
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('redirect_to', 'varchar(50)')
    .addColumn('reserved_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('changed_by', id)
    .addColumn('change_reason', 'varchar(500)')
    .addColumn('changed_at', dt)
    .addCheckConstraint('tenancy_slug_registry_kind_ck', sql`kind = 'business'`)
    .addCheckConstraint('tenancy_slug_registry_state_ck', sql`state IN ('reserved', 'active', 'redirect', 'blocked')`)
    .execute();
  await db.schema.createIndex('tenancy_slug_registry_business_idx').on('tenancy_slug_registry').columns(['tenant_id', 'business_id']).execute();
  await db.schema.createIndex('tenancy_slug_registry_orphan_idx').on('tenancy_slug_registry').columns(['state', 'reserved_at']).execute();

  await db.schema
    .createTable('tenancy_reserved_term')
    .addColumn('term', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('added_by', 'varchar(64)', (c) => c.notNull())
    .addColumn('added_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('tenancy_reserved_term_kind_ck', sql`kind IN ('route', 'offensive', 'trademark')`)
    .execute();

  await db.schema
    .createTable('tenancy_vertical')
    .addColumn('vertical_code', 'varchar(48)', (c) => c.primaryKey())
    .addColumn('cluster', 'varchar(16)', (c) => c.notNull())
    .addColumn('category', 'varchar(80)', (c) => c.notNull())
    .addColumn('vocabulary', 'json', (c) => c.notNull())
    .addColumn('default_fields', 'json', (c) => c.notNull())
    .addColumn('price_display', 'varchar(8)', (c) => c.notNull())
    .addColumn('health_restrictions', 'boolean', (c) => c.notNull())
    .addColumn('phase', 'varchar(8)', (c) => c.notNull())
    .addColumn('enabled', 'boolean', (c) => c.notNull())
    .addCheckConstraint('tenancy_vertical_price_ck', sql`price_display IN ('public', 'never')`)
    .execute();

  await db.schema
    .createTable('tenancy_terms_document')
    .addColumn('document_type', 'varchar(8)', (c) => c.notNull())
    .addColumn('version', 'varchar(16)', (c) => c.notNull())
    .addColumn('url', 'varchar(512)', (c) => c.notNull())
    .addColumn('sha256', 'char(64)', (c) => c.notNull())
    .addColumn('effective_at', dt, (c) => c.notNull())
    .addPrimaryKeyConstraint('tenancy_terms_document_pk', ['document_type', 'version'])
    .addCheckConstraint('tenancy_terms_document_type_ck', sql`document_type IN ('terms', 'privacy')`)
    .execute();

  await db.schema
    .createTable('tenancy_setting')
    .addColumn('setting_key', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('value', 'json', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('updated_by', id, (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('tenancy_crypto_key')
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('wrapped_dek', 'varchar(255)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('tenancy_onboarding')
    .addColumn('tenant_id', id, (c) => c.primaryKey())
    .addColumn('account_id', id, (c) => c.notNull())
    .addColumn('idempotency_key', 'varchar(128)', (c) => c.notNull())
    .addColumn('path', 'varchar(8)', (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id)
    .addColumn('business_name', 'varchar(80)', (c) => c.notNull())
    .addColumn('vertical_code', 'varchar(48)', (c) => c.notNull())
    .addColumn('slug', 'varchar(50)', (c) => c.notNull())
    .addColumn('solo_location', 'varchar(2048)')
    .addColumn('state', 'varchar(12)', (c) => c.notNull())
    .addColumn('last_error', 'varchar(64)')
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('completed_at', dt)
    .addColumn('background_notified_at', dt)
    .addCheckConstraint('tenancy_onboarding_path_ck', sql`path IN ('solo', 'network')`)
    .addCheckConstraint('tenancy_onboarding_state_ck', sql`state IN ('pending', 'completed', 'failed')`)
    .addUniqueConstraint('tenancy_onboarding_idem_uq', ['account_id', 'idempotency_key'])
    .execute();

  for (const v of VERTICALS) {
    await db
      .insertInto('tenancy_vertical')
      .values({
        vertical_code: v.vertical_code,
        cluster: v.cluster,
        category: v.category,
        vocabulary: JSON.stringify({ customer_label: v.customer_label }),
        default_fields: JSON.stringify({}),
        price_display: v.price_display,
        health_restrictions: v.health_restrictions,
        phase: v.phase,
        enabled: v.enabled,
      })
      .execute();
  }
  for (const term of RESERVED_ROUTES) await db.insertInto('tenancy_reserved_term').values({ term, kind: 'route', added_by: 'seed-005' }).execute();
  for (const term of OFFENSIVE) await db.insertInto('tenancy_reserved_term').values({ term, kind: 'offensive', added_by: 'seed-005' }).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const t of ['tenancy_onboarding', 'tenancy_crypto_key', 'tenancy_setting', 'tenancy_terms_document', 'tenancy_vertical', 'tenancy_reserved_term', 'tenancy_slug_registry']) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

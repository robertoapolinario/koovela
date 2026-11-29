import { sql, type Kysely } from 'kysely';

/**
 * Projeção `business_slug` (spec 003, T061; spec 005 data-model §3): slug → tenant, lida pelo gateway
 * para resolver o tenant de rotas públicas e do consumidor (`/v1/public/{slug}/…`,
 * `/v1/consumer/businesses/{slug}/…`; REQ-IDN-040). Dono de escrita: `tenancy` (alimentada por
 * evento da 005); o gateway só lê (grant de leitura em infra/migrations/src/grants.ts).
 */
export const phase = 'expand';
export const space = 'koovela_projections';
export const appendOnly: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('tenancy_business_slug')
    .addColumn('slug', 'varchar(63)', (c) => c.primaryKey())
    .addColumn('tenant_id', sql`BINARY(16)`, (c) => c.notNull())
    .addColumn('business_id', sql`BINARY(16)`)
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('redirect_to', 'varchar(63)')
    .addColumn('updated_at', sql`DATETIME(6)`, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('tenancy_business_slug_state_ck', sql`state IN ('reserved', 'active', 'redirect', 'blocked')`)
    .execute();
  await db.schema.createIndex('tenancy_business_slug_tenant_idx').on('tenancy_business_slug').column('tenant_id').execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('tenancy_business_slug').execute();
}

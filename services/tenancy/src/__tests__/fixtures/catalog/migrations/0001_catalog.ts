import { sql, type Kysely } from 'kysely';

/** Domínio de teste com tabelas no schema do tenant, para provisionar algo real (T025–T028). */
export const phase = 'expand';
export const appendOnly = ['catalog_price_history'];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema.createTable('catalog_category').addColumn('id', 'binary(16)', (c) => c.primaryKey()).addColumn('name', 'varchar(80)', (c) => c.notNull()).execute();
  await db.schema
    .createTable('catalog_service')
    .addColumn('id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('category_id', 'binary(16)', (c) => c.notNull().references('catalog_category.id'))
    .addColumn('price_cents', 'integer', (c) => c.notNull())
    .addCheckConstraint('catalog_service_price_ck', sql`price_cents >= 0`)
    .execute();
  await db.schema
    .createTable('catalog_price_history')
    .addColumn('id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('service_id', 'binary(16)', (c) => c.notNull())
    .addColumn('price_cents', 'integer', (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('catalog_price_history').execute();
  await db.schema.dropTable('catalog_service').execute();
  await db.schema.dropTable('catalog_category').execute();
}

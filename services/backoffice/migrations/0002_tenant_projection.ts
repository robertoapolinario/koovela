import { sql, type Kysely } from 'kysely';

/**
 * Projeção de tenants do `backoffice` (spec 004, T052; REQ-FLG-008): estado de cada tenant, alimentado
 * pelos eventos `tenancy.tenant.*.v1` (o `backoffice` não lê tabela do `tenancy`), para a prévia de
 * "quantos tenants serão afetados" antes de salvar uma flag. A vertical chega com a spec 005; até lá, nula.
 */
export const phase = 'expand';
export const space = 'koovela_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('backoffice_tenant_projection')
    .addColumn('tenant_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('state', 'varchar(24)', (c) => c.notNull())
    .addColumn('vertical', 'varchar(32)')
    .addColumn('updated_at', sql`datetime(3)`, (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('backoffice_tenant_projection').ifExists().execute();
}

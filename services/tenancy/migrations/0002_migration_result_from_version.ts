import { sql, type Kysely } from 'kysely';

/**
 * Versão de partida por tenant e domínio numa execução de migração (spec 002, T044; data-model.md
 * `migration_tenant_result.from_version`). O rollback de uma execução reverte, em cada tenant, as
 * migrações acima de `from_version`, sem depender de relógio. Coluna nula: linhas antigas seguem válidas.
 */
export const phase = 'expand';
export const space = 'koovela_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE tenancy_migration_tenant_result ADD COLUMN from_version INT NULL, ALGORITHM=INSTANT`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE tenancy_migration_tenant_result DROP COLUMN from_version, ALGORITHM=INSTANT`.execute(db);
}

import type { Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

/**
 * Formas de multa permitidas pelo back-office (spec 010, T009; H3, D55).
 * Guardadas no banco global para que `core` e `workers` leiam sempre o mesmo valor.
 * Sem linha gravada, vale apenas `record_only`.
 *
 * O número 0025 evita colisão com migrações de tenant da 014 (0015+) e com payments/0023-0024.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_policy_fee_forms')
    .addColumn('setting_key', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('allowed_forms', 'json', (c) => c.notNull())
    .addColumn('updated_at', 'datetime(6)', (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_policy_fee_forms').ifExists().execute();
}

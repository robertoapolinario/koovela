import { sql, type Kysely } from 'kysely';

/**
 * Configuração da fila de espera por negócio (spec 014, US3; data-model.md). Expand: só uma tabela nova.
 * Sem linha, vale o padrão: a vaga que abre é oferecida sozinha à fila.
 */
export const phase = 'expand';

const id = 'binary(16)';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_waitlist_settings')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('auto_offer_enabled', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('updated_by', id)
    .addColumn('updated_at', sql`datetime(6)`, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_waitlist_settings').ifExists().execute();
}

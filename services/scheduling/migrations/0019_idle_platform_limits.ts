import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

export const phase = 'expand';
export const space = 'koovela_platform';
export const appendOnly = ['scheduling_inbox', 'scheduling_idle_platform_limits'];

/** Limites do horário ocioso que a Gestão define (spec 014, US4; PEN-18, D61) e outbox global para a trilha dela. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await createOutboxTables(db, 'scheduling');

  // Uma linha por versão; vale a maior.
  await db.schema
    .createTable('scheduling_idle_platform_limits')
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('max_discount_bps', 'integer', (c) => c.notNull())
    .addColumn('lead_min_hours', 'integer', (c) => c.notNull())
    .addColumn('lead_max_hours', 'integer', (c) => c.notNull())
    .addColumn('max_offers_per_week', 'integer', (c) => c.notNull())
    .addColumn('eligible_since_days', 'integer', (c) => c.notNull())
    .addColumn('created_by', 'binary(16)')
    .addColumn('created_at', sql`datetime(6)`, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('chk_idle_limits_lead', sql`lead_min_hours >= 0 AND lead_max_hours > lead_min_hours`)
    .addCheckConstraint('chk_idle_limits_discount', sql`max_discount_bps BETWEEN 0 AND 10000`)
    .execute();
  await db
    .insertInto('scheduling_idle_platform_limits')
    // Valores iniciais da PEN-18. Saúde não entra aqui: não ter horário ocioso com desconto é regra fixa (PEN-06).
    .values({ version: 1, max_discount_bps: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_week: 2, eligible_since_days: 180 })
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_idle_platform_limits').ifExists().execute();
  await dropOutboxTables(db, 'scheduling');
}

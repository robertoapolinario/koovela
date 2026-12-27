import { sql, type Kysely } from 'kysely';

/**
 * Fila de espera (spec 014, T006; data-model.md). Expand: só uma tabela nova no schema do tenant.
 * `scheduling_waitlist_entry`: quem espera qual serviço, em que filial, com quem e em que período.
 * `expires_at` é o fim do último dia do período no fuso da filial, para o encerramento não recalcular fuso.
 */
export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_waitlist_entry')
    .addColumn('entry_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('professional_id', id)
    .addColumn('period_from', 'date', (c) => c.notNull())
    .addColumn('period_to', 'date', (c) => c.notNull())
    .addColumn('day_window', 'json')
    .addColumn('queued_at', dt, (c) => c.notNull())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull().defaultTo('active'))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('chk_waitlist_state', sql`state IN ('active', 'offered', 'fulfilled', 'cancelled', 'expired', 'closed_auto')`)
    .addCheckConstraint('chk_waitlist_item', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('chk_waitlist_period', sql`period_from <= period_to AND DATEDIFF(period_to, period_from) <= 30`)
    .execute();
  await db.schema.createIndex('sched_waitlist_branch_idx').on('scheduling_waitlist_entry').columns(['branch_id', 'state', 'period_from', 'period_to']).execute();
  await db.schema.createIndex('sched_waitlist_cons_idx').on('scheduling_waitlist_entry').columns(['consumer_id', 'business_id', 'state']).execute();
  await db.schema.createIndex('sched_waitlist_exp_idx').on('scheduling_waitlist_entry').columns(['state', 'expires_at']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_waitlist_entry').ifExists().execute();
}

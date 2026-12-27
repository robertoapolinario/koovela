import { sql, type Kysely } from 'kysely';

/**
 * Vaga oferecida à fila (spec 014, US2; data-model.md). Expand: só tabelas novas no schema do tenant.
 * `scheduling_slot_opening`: horário liberado que ainda tem rodada a fazer. `next_run_at` marca a próxima rodada
 * (prazo da rodada em curso, ou fim do silêncio) e serve de trava curta entre `workers`.
 * `scheduling_slot_offer`: oferta de um horário a uma pessoa; a mesma pessoa nunca recebe o mesmo horário duas vezes.
 */
export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_slot_opening')
    .addColumn('opening_id', id, (c) => c.primaryKey())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('free_from', dt, (c) => c.notNull())
    .addColumn('free_to', dt, (c) => c.notNull())
    .addColumn('next_run_at', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('chk_slot_opening_range', sql`free_from < free_to`)
    .execute();
  await db.schema.createIndex('sched_opening_due_idx').on('scheduling_slot_opening').columns(['next_run_at']).execute();
  await db.schema.createIndex('sched_opening_prof_idx').on('scheduling_slot_opening').columns(['professional_id', 'branch_id', 'free_from']).execute();

  await db.schema
    .createTable('scheduling_slot_offer')
    .addColumn('offer_id', id, (c) => c.primaryKey())
    .addColumn('offer_group_id', id, (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('end_at', dt, (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('entry_id', id)
    .addColumn('round', 'integer', (c) => c.notNull())
    .addColumn('sent_at', dt, (c) => c.notNull())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull().defaultTo('sent'))
    .addColumn('updated_at', dt, (c) => c.notNull())
    .addCheckConstraint('chk_slot_offer_kind', sql`kind IN ('waitlist', 'idle')`)
    .addCheckConstraint('chk_slot_offer_state', sql`state IN ('sent', 'accepted', 'lost', 'expired', 'declined')`)
    .addCheckConstraint('chk_slot_offer_item', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('chk_slot_offer_range', sql`start_at < end_at AND expires_at <= start_at`)
    .addUniqueConstraint('uq_slot_offer_person', ['branch_id', 'professional_id', 'start_at', 'consumer_id'])
    .execute();
  await db.schema.createIndex('sched_offer_due_idx').on('scheduling_slot_offer').columns(['state', 'expires_at']).execute();
  await db.schema.createIndex('sched_offer_cons_idx').on('scheduling_slot_offer').columns(['consumer_id', 'state']).execute();
  await db.schema.createIndex('sched_offer_group_idx').on('scheduling_slot_offer').columns(['offer_group_id']).execute();
  await db.schema.createIndex('sched_offer_entry_idx').on('scheduling_slot_offer').columns(['entry_id', 'state']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_slot_offer').ifExists().execute();
  await db.schema.dropTable('scheduling_slot_opening').ifExists().execute();
}

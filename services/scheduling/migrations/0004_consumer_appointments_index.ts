import { sql, type Kysely } from 'kysely';

/**
 * Migração global em `koovela_projections` (spec 009; data-model.md; research R5):
 * Projeção global "Meus agendamentos" (`scheduling_consumer_appointments_index`, prefixo do dono `scheduling`),
 * indexada de forma síncrona na criação do rascunho e atualizada pelos eventos sem expor dados entre tenants nem PII.
 */
export const phase = 'expand';
export const space = 'koovela_projections';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_consumer_appointments_index')
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('business_name', 'varchar(120)', (c) => c.notNull())
    .addColumn('business_slug', 'varchar(80)', (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('branch_name', 'varchar(120)', (c) => c.notNull())
    .addColumn('service_name', 'varchar(160)', (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('professional_display_name', 'varchar(120)', (c) => c.notNull())
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('end_at', dt, (c) => c.notNull())
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('establishment_unavailable', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('allowed_actions', 'json', (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('sched_cons_appt_pk', ['consumer_id', 'tenant_id', 'appointment_id'])
    .execute();

  await db.schema
    .createIndex('sched_cons_appt_start_idx')
    .on('scheduling_consumer_appointments_index')
    .columns(['consumer_id', 'start_at'])
    .execute();

  await db.schema
    .createIndex('sched_cons_appt_tenant_idx')
    .on('scheduling_consumer_appointments_index')
    .columns(['tenant_id', 'appointment_id'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_consumer_appointments_index').ifExists().execute();
}

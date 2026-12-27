import { sql, type Kysely } from 'kysely';

/**
 * Regra de horário ocioso e preço com desconto (spec 014, US4; data-model.md). Expand: uma tabela nova e colunas
 * anuláveis ou com padrão. Cada gravação da regra é uma versão imutável; vale a mais nova.
 */
export const phase = 'expand';
export const appendOnly = ['scheduling_idle_rule_version'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_idle_rule_version')
    .addColumn('version_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('enabled', 'boolean', (c) => c.notNull())
    // Listas vazias valem "todos".
    .addColumn('service_ids', 'json', (c) => c.notNull())
    .addColumn('professional_ids', 'json', (c) => c.notNull())
    .addColumn('weekdays', 'json', (c) => c.notNull())
    .addColumn('time_windows', 'json', (c) => c.notNull())
    .addColumn('lead_min_hours', 'integer', (c) => c.notNull())
    .addColumn('lead_max_hours', 'integer', (c) => c.notNull())
    .addColumn('discount_bps', 'integer', (c) => c.notNull())
    .addColumn('eligible_since_days', 'integer', (c) => c.notNull())
    .addColumn('max_offers_per_consumer_week', 'integer', (c) => c.notNull())
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addCheckConstraint('chk_idle_rule_lead', sql`lead_min_hours >= 0 AND lead_max_hours > lead_min_hours`)
    .addCheckConstraint('chk_idle_rule_discount', sql`discount_bps BETWEEN 0 AND 10000`)
    .addCheckConstraint('chk_idle_rule_people', sql`eligible_since_days >= 0 AND max_offers_per_consumer_week >= 1`)
    .addUniqueConstraint('uq_idle_rule_number', ['business_id', 'number'])
    .execute();

  await sql`ALTER TABLE scheduling_slot_offer ADD COLUMN discount_bps INT NULL, ADD COLUMN price_cents BIGINT NULL, ALGORITHM=INSTANT`.execute(db);
  await sql`ALTER TABLE scheduling_appointment ADD COLUMN idle_discount_cents BIGINT NOT NULL DEFAULT 0, ALGORITHM=INSTANT`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_appointment DROP COLUMN idle_discount_cents, ALGORITHM=INSTANT`.execute(db);
  await sql`ALTER TABLE scheduling_slot_offer DROP COLUMN price_cents, DROP COLUMN discount_bps, ALGORITHM=INSTANT`.execute(db);
  await db.schema.dropTable('scheduling_idle_rule_version').ifExists().execute();
}

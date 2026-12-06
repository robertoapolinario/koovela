import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Schema do tenant da spec 008 (T007; data-model.md):
 * - `scheduling_settings`: configurações versionadas por negócio;
 * - `scheduling_occupancy`: ocupações (hold, definitive, external_block) com colunas latentes;
 * - `scheduling_occupancy_cell`: células de 5 min com PK `(professional_id, cell_start)`,
 *   particionada por mês (`YEAR(cell_start)*100 + MONTH(cell_start)`), sem FK (MySQL não aceita FK
 *   em tabela particionada; órfãs verificadas por job T055);
 * - `scheduling_resource_cell`: células de recurso com PK `(resource_id, cell_start)`;
 * - `scheduling_consumer_hold_counter`: limite de 2 holds ativos por consumidor e negócio;
 * - outbox e inbox do domínio.
 */
export const phase = 'expand';
export const appendOnly = ['scheduling_inbox'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

function buildInitialMonthPartitions(): string {
  const parts: string[] = [];
  for (let year = 2026; year <= 2028; year += 1) {
    const maxMonth = year === 2028 ? 6 : 12;
    for (let month = 1; month <= maxMonth; month += 1) {
      const nextYear = month === 12 ? year + 1 : year;
      const nextMonth = month === 12 ? 1 : month + 1;
      const pName = `p${year}${String(month).padStart(2, '0')}`;
      const bound = nextYear * 100 + nextMonth;
      parts.push(`PARTITION ${pName} VALUES LESS THAN (${bound})`);
    }
  }
  return parts.join(',\n  ');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_settings')
    .addColumn('settings_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('slot_grid_min', 'integer', (c) => c.notNull().defaultTo(15))
    .addColumn('min_lead_min', 'integer', (c) => c.notNull().defaultTo(120))
    .addColumn('horizon_days', 'integer', (c) => c.notNull().defaultTo(60))
    .addColumn('consumer_picks_professional', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('any_professional_rule', 'varchar(24)', (c) => c.notNull().defaultTo('least_busy_day'))
    .addColumn('valid_from', dt, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('sched_settings_biz_ver_uq', ['business_id', 'version'])
    .addCheckConstraint('sched_settings_grid_ck', sql`slot_grid_min IN (5, 10, 15, 20, 30, 60)`)
    .addCheckConstraint('sched_settings_lead_ck', sql`min_lead_min BETWEEN 0 AND 4320`)
    .addCheckConstraint('sched_settings_horizon_ck', sql`horizon_days BETWEEN 7 AND 365`)
    .addCheckConstraint('sched_settings_any_ck', sql`any_professional_rule IN ('least_busy_day')`)
    .execute();
  await db.schema.createIndex('sched_settings_biz_vf_idx').on('scheduling_settings').columns(['business_id', 'valid_from']).execute();

  await db.schema
    .createTable('scheduling_occupancy')
    .addColumn('occupancy_id', id, (c) => c.primaryKey())
    .addColumn('parent_occupancy_id', id)
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('person_id', id)
    .addColumn('resource_id', id)
    .addColumn('item_kind', 'varchar(10)', (c) => c.notNull().defaultTo('service'))
    .addColumn('item_id', id)
    .addColumn('service_version_id', id)
    .addColumn('subject_id', id)
    .addColumn('duration_rule_version_id', id)
    .addColumn('protected_start', dt, (c) => c.notNull())
    .addColumn('protected_end', dt, (c) => c.notNull())
    .addColumn('shown_start', dt, (c) => c.notNull())
    .addColumn('shown_end', dt, (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('expires_at', dt)
    .addColumn('extended', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('origin', 'varchar(24)', (c) => c.notNull())
    .addColumn('appointment_id', id)
    .addColumn('step_index', 'integer')
    .addColumn('consumer_id', id)
    .addColumn('override_reason', 'varchar(500)')
    .addColumn('created_by', id)
    .addColumn('capacity_unit', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('granularity', 'varchar(16)', (c) => c.notNull().defaultTo('cells'))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('confirmed_at', dt)
    .addColumn('released_at', dt)
    .addColumn('release_reason', 'varchar(32)')
    .addCheckConstraint('sched_occ_kind_ck', sql`kind IN ('hold', 'definitive', 'external_block')`)
    .addCheckConstraint('sched_occ_item_ck', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint(
      'sched_occ_origin_ck',
      sql`origin IN ('consumer_app', 'consumer_web', 'staff_panel', 'pro_app', 'series', 'waitlist', 'idle_offer', 'class', 'combo_swap', 'lesson', 'event_hold', 'discovery', 'campaign', 'favorite')`,
    )
    .addCheckConstraint('sched_occ_gran_ck', sql`granularity IN ('cells', 'day_period')`)
    .addCheckConstraint('sched_occ_cap_ck', sql`capacity_unit >= 1`)
    .addCheckConstraint('sched_occ_prot_ck', sql`protected_start < protected_end`)
    .addCheckConstraint('sched_occ_shown_ck', sql`shown_start < shown_end`)
    .execute();
  await db.schema.createIndex('sched_occ_pro_win_idx').on('scheduling_occupancy').columns(['professional_id', 'released_at', 'protected_start', 'protected_end']).execute();
  await db.schema.createIndex('sched_occ_parent_idx').on('scheduling_occupancy').column('parent_occupancy_id').execute();
  await db.schema.createIndex('sched_occ_hold_exp_idx').on('scheduling_occupancy').columns(['kind', 'released_at', 'expires_at']).execute();
  await db.schema.createIndex('sched_occ_cons_idx').on('scheduling_occupancy').columns(['consumer_id', 'business_id', 'kind', 'released_at']).execute();
  await db.schema.createIndex('sched_occ_res_idx').on('scheduling_occupancy').columns(['resource_id', 'released_at', 'protected_start', 'protected_end']).execute();

  await sql
    .raw(
      `CREATE TABLE \`scheduling_occupancy_cell\` (
  \`professional_id\` binary(16) NOT NULL,
  \`cell_start\` datetime NOT NULL,
  \`occupancy_id\` binary(16) NOT NULL,
  PRIMARY KEY (\`professional_id\`, \`cell_start\`),
  KEY \`sched_cell_occ_idx\` (\`occupancy_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
PARTITION BY RANGE (YEAR(\`cell_start\`) * 100 + MONTH(\`cell_start\`)) (
  ${buildInitialMonthPartitions()}
)`,
    )
    .execute(db);

  await db.schema
    .createTable('scheduling_resource_cell')
    .addColumn('resource_id', id, (c) => c.notNull())
    .addColumn('cell_start', 'datetime', (c) => c.notNull())
    .addColumn('occupancy_id', id, (c) => c.notNull())
    .addPrimaryKeyConstraint('sched_res_cell_pk', ['resource_id', 'cell_start'])
    .execute();
  await db.schema.createIndex('sched_res_cell_occ_idx').on('scheduling_resource_cell').column('occupancy_id').execute();

  await db.schema
    .createTable('scheduling_consumer_hold_counter')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('active_holds', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('sched_hold_counter_pk', ['business_id', 'consumer_id'])
    .addCheckConstraint('sched_hold_counter_ck', sql`active_holds BETWEEN 0 AND 2`)
    .execute();

  await createOutboxTables(db, 'scheduling');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'scheduling');
  await db.schema.dropTable('scheduling_consumer_hold_counter').ifExists().execute();
  await db.schema.dropTable('scheduling_resource_cell').ifExists().execute();
  await db.schema.dropTable('scheduling_occupancy_cell').ifExists().execute();
  await db.schema.dropTable('scheduling_occupancy').ifExists().execute();
  await db.schema.dropTable('scheduling_settings').ifExists().execute();
}

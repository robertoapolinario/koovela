import { sql, type Kysely } from 'kysely';

/**
 * Schema do tenant da spec 009 (T007; data-model.md):
 * - `scheduling_appointment`: ciclo de vida completo com origem/canal, versões congeladas e nota cifrada;
 * - `scheduling_appointment_step`: etapas de combo vinculadas às ocupações da 008;
 * - `scheduling_appointment_transition`: histórico append-only das transições;
 * - `scheduling_consumer_future_counter`: trava transacional do limite de 5 agendamentos futuros;
 * - `scheduling_client_link`: vínculo não sensível de clientes do tenant (nome em cache, pré-cadastro);
 * - `scheduling_pending_record`: lista de pendentes de registro ao fim do dia;
 * - `scheduling_affected_appointment`: fila de agendamentos afetados por mudanças de escala/horário.
 */
export const phase = 'expand';
export const appendOnly = ['scheduling_appointment_transition'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_appointment')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('subject_id', id)
    .addColumn('professional_id', id, (c) => c.notNull())
    .addColumn('item_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('item_id', id, (c) => c.notNull())
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('end_at', dt, (c) => c.notNull())
    .addColumn('timezone', 'varchar(64)', (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('origin_ref', 'varchar(128)')
    .addColumn('origin', 'varchar(24)', (c) => c.notNull())
    .addColumn('channel', 'varchar(24)', (c) => c.notNull())
    .addColumn('consumer_chose_professional', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('note', 'varchar(1024)')
    .addColumn('occupancy_id', id)
    .addColumn('rescheduled_from_id', id)
    .addColumn('price_snapshot_cents', 'bigint', (c) => c.notNull())
    .addColumn('currency', 'char(3)', (c) => c.notNull().defaultTo('BRL'))
    .addColumn('gift_card_applied_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('gift_card_id', id)
    .addColumn('campaign_discount_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('campaign_id', id)
    .addColumn('loyalty_discount_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('loyalty_redemption_id', id)
    .addColumn('final_amount_cents', 'bigint')
    .addColumn('frozen', 'json', (c) => c.notNull())
    .addColumn('checked_in_at', dt)
    .addColumn('checked_out_at', dt)
    .addColumn('recorded_offline', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_by', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint(
      'sched_appt_state_ck',
      sql`state IN ('RASCUNHO', 'PENDENTE_PAGAMENTO', 'CONFIRMADO', 'EM_ATENDIMENTO', 'CONCLUIDO', 'CANCELADO_USUARIO', 'CANCELADO_ESTABELECIMENTO', 'NO_SHOW', 'REAGENDADO', 'EXPIRADO')`,
    )
    .addCheckConstraint(
      'sched_appt_origin_ck',
      sql`origin IN ('link', 'qr', 'direct', 'manual', 'series', 'waitlist', 'idle_offer', 'discovery', 'campaign', 'favorite', 'lesson')`,
    )
    .addCheckConstraint(
      'sched_appt_channel_ck',
      sql`channel IN ('consumer_app', 'consumer_web', 'staff_panel', 'pro_app')`,
    )
    .addCheckConstraint('sched_appt_item_ck', sql`item_kind IN ('service', 'combo')`)
    .addCheckConstraint('sched_appt_curr_ck', sql`currency = 'BRL'`)
    .addCheckConstraint('sched_appt_price_ck', sql`price_snapshot_cents >= 0`)
    .addCheckConstraint('sched_appt_win_ck', sql`start_at < end_at`)
    .execute();

  await db.schema.createIndex('sched_appt_branch_start_idx').on('scheduling_appointment').columns(['branch_id', 'start_at']).execute();
  await db.schema.createIndex('sched_appt_pro_start_idx').on('scheduling_appointment').columns(['professional_id', 'start_at']).execute();
  await db.schema.createIndex('sched_appt_cons_start_idx').on('scheduling_appointment').columns(['consumer_id', 'start_at']).execute();

  await db.schema
    .createTable('scheduling_appointment_step')
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('step_index', 'integer', (c) => c.notNull())
    .addColumn('service_id', id, (c) => c.notNull())
    .addColumn('service_version_id', id, (c) => c.notNull())
    .addColumn('start_at', dt, (c) => c.notNull())
    .addColumn('end_at', dt, (c) => c.notNull())
    .addColumn('occupancy_id', id, (c) => c.notNull())
    .addColumn('checked_in_at', dt)
    .addColumn('checked_out_at', dt)
    .addPrimaryKeyConstraint('sched_appt_step_pk', ['appointment_id', 'step_index'])
    .addCheckConstraint('sched_appt_step_win_ck', sql`start_at < end_at`)
    .execute();

  await db.schema
    .createTable('scheduling_appointment_transition')
    .addColumn('transition_id', id, (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('from_state', 'varchar(32)')
    .addColumn('to_state', 'varchar(32)', (c) => c.notNull())
    .addColumn('actor_type', 'varchar(16)', (c) => c.notNull())
    .addColumn('actor_id', id, (c) => c.notNull())
    .addColumn('origin', 'varchar(32)', (c) => c.notNull())
    .addColumn('reason', 'varchar(500)')
    .addColumn('occurred_at', dt, (c) => c.notNull())
    .addColumn('correlation_id', id, (c) => c.notNull())
    .addCheckConstraint('sched_appt_tr_actor_ck', sql`actor_type IN ('consumer', 'staff', 'system', 'payments')`)
    .execute();
  await db.schema
    .createIndex('sched_appt_tr_appt_idx')
    .on('scheduling_appointment_transition')
    .columns(['appointment_id', 'occurred_at'])
    .execute();

  await db.schema
    .createTable('scheduling_consumer_future_counter')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('future_count', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('sched_fut_cnt_pk', ['business_id', 'consumer_id'])
    .addCheckConstraint('sched_fut_cnt_ck', sql`future_count >= 0`)
    .execute();

  await db.schema
    .createTable('scheduling_client_link')
    .addColumn('consumer_id', id, (c) => c.primaryKey())
    .addColumn('first_appointment_at', dt, (c) => c.notNull())
    .addColumn('display_name_cache', 'varchar(120)', (c) => c.notNull())
    .addColumn('pre_registered', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema.createIndex('sched_client_link_name_idx').on('scheduling_client_link').column('display_name_cache').execute();

  await db.schema
    .createTable('scheduling_pending_record')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('local_date', 'date', (c) => c.notNull())
    .addColumn('resolution', 'varchar(32)')
    .addColumn('resolved_by', id)
    .addColumn('resolved_at', dt)
    .addCheckConstraint('sched_pend_rec_ck', sql`resolution IS NULL OR resolution IN ('checked_in_late', 'no_show', 'cancelled')`)
    .execute();
  await db.schema.createIndex('sched_pend_rec_date_idx').on('scheduling_pending_record').columns(['local_date', 'resolution']).execute();

  await db.schema
    .createTable('scheduling_affected_appointment')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('cause', 'varchar(24)', (c) => c.notNull())
    .addColumn('detected_at', dt, (c) => c.notNull())
    .addColumn('resolution', 'varchar(32)')
    .addColumn('resolved_at', dt)
    .addCheckConstraint('sched_aff_cause_ck', sql`cause IN ('schedule', 'time_off', 'block', 'swap', 'branch_hours')`)
    .addCheckConstraint('sched_aff_res_ck', sql`resolution IS NULL OR resolution IN ('rescheduled', 'professional_changed', 'cancelled', 'kept')`)
    .execute();
  await db.schema.createIndex('sched_aff_res_idx').on('scheduling_affected_appointment').columns(['resolution', 'detected_at']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_affected_appointment').ifExists().execute();
  await db.schema.dropTable('scheduling_pending_record').ifExists().execute();
  await db.schema.dropTable('scheduling_client_link').ifExists().execute();
  await db.schema.dropTable('scheduling_consumer_future_counter').ifExists().execute();
  await db.schema.dropTable('scheduling_appointment_transition').ifExists().execute();
  await db.schema.dropTable('scheduling_appointment_step').ifExists().execute();
  await db.schema.dropTable('scheduling_appointment').ifExists().execute();
}

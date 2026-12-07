import { sql, type Kysely } from 'kysely';

/**
 * Proteção em banco de agendamentos CONCLUIDO (spec 009; DF 6.1 invariante 5; REQ-AGE-003):
 * `scheduling_appointment_concluded_lock` é appendOnly (sem UPDATE/DELETE pelo role do domínio) e
 * mantém FK `ON DELETE RESTRICT` para `scheduling_appointment`, impedindo exclusão em nível de SGBD
 * sem depender de triggers (vedados nas baselines do executor).
 */
export const phase = 'expand';
export const appendOnly = ['scheduling_appointment_concluded_lock'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_appointment_concluded_lock')
    .addColumn('appointment_id', id, (c) => c.primaryKey())
    .addColumn('concluded_at', dt, (c) => c.notNull())
    .addForeignKeyConstraint(
      'sched_appt_concluded_fk',
      ['appointment_id'],
      'scheduling_appointment',
      ['appointment_id'],
      (cb) => cb.onDelete('restrict'),
    )
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_appointment_concluded_lock').ifExists().execute();
}

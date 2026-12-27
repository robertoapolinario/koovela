import type { Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

/** De que tenant é o agendamento: a rota do consumidor só traz o id dele (spec 016). Sem dado pessoal. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_appointment_tenant')
    .addColumn('appointment_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_appointment_tenant').ifExists().execute();
}

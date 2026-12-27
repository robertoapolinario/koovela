import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

const id = 'binary(16)';

/** Pico de avaliações combinadas no schema do tenant (spec 016, história 5). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // Nulo nos agendamentos recebidos antes desta coluna: não contam para o pico.
  await sql`ALTER TABLE engagement_appointment_ref ADD COLUMN origin VARCHAR(16) NULL, ALGORITHM=INSTANT`.execute(db);

  // O pagamento e o agendamento chegam por filas diferentes, em qualquer ordem.
  await db.schema
    .createTable('engagement_on_site_payment')
    .addColumn('payment_id', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('voided', 'boolean', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_eosp_appointment').on('engagement_on_site_payment').column('appointment_id').execute();

  // Avaliações enviadas por dia, no fuso da filial: a média sai daqui, sem reler as avaliações.
  await db.schema
    .createTable('engagement_review_volume')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('day', 'char(10)', (c) => c.notNull())
    .addColumn('submitted', 'integer', (c) => c.notNull())
    .addColumn('manual_on_site', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('pk_engagement_review_volume', ['business_id', 'day'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  for (const table of ['engagement_review_volume', 'engagement_on_site_payment']) await db.schema.dropTable(table).ifExists().execute();
  await sql`ALTER TABLE engagement_appointment_ref DROP COLUMN origin, ALGORITHM=INSTANT`.execute(db);
}

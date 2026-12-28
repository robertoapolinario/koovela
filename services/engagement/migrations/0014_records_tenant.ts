import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/**
 * Ficha e base de consumidores no schema do tenant (spec 020 US5/US6).
 * Os números da ficha saem dos fatos na hora da consulta, porque a janela de 12 meses anda mesmo sem evento novo;
 * por isso não há tabela de contadores. Nenhum texto de anotação ou alerta entra aqui.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_records_profile')
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('preferred_name', 'varchar(120)')
    .addColumn('preferred_professional_id', id)
    .addColumn('operational_note', 'varchar(500)')
    .addColumn('tags', 'json')
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('pk_erp', ['business_id', 'consumer_id'])
    .execute();

  // Nome para a busca e celular só mascarado; o contato completo é lido da 003 na hora.
  await db.schema
    .createTable('engagement_records_contact')
    .addColumn('consumer_id', id, (c) => c.primaryKey())
    .addColumn('display_name', 'varchar(200)')
    .addColumn('display_name_norm', 'varchar(200)')
    .addColumn('phone_masked', 'varchar(32)')
    .addColumn('synced_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_erc_name').on('engagement_records_contact').column('display_name_norm').execute();

  // Pagamentos da 012, para o gasto em 12 meses. O id do pagamento é texto opaco.
  await db.schema
    .createTable('engagement_records_payment')
    .addColumn('payment_id', 'varchar(64)', (c) => c.primaryKey())
    .addColumn('appointment_id', id)
    .addColumn('amount_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('refunded_cents', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('voided', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('paid_at', dt)
    .execute();
  await db.schema.createIndex('ix_erpay_appointment').on('engagement_records_payment').column('appointment_id').execute();

  await db.schema
    .createTable('engagement_records_series')
    .addColumn('series_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('state', 'varchar(32)', (c) => c.notNull())
    .addColumn('last_event_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_erser_consumer').on('engagement_records_series').column('consumer_id').execute();

  await db.schema
    .createTable('engagement_records_balance')
    .addColumn('account_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('balance', 'integer', (c) => c.notNull())
    .addColumn('expires_at', dt)
    .addColumn('last_event_at', dt, (c) => c.notNull())
    .execute();
  await db.schema.createIndex('ix_erbal_consumer').on('engagement_records_balance').columns(['business_id', 'consumer_id']).execute();

  await sql`ALTER TABLE engagement_appointment_ref ADD INDEX ix_ear_business_consumer (business_id, consumer_id, branch_id), ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE engagement_appointment_ref DROP INDEX ix_ear_business_consumer, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
  for (const table of ['balance', 'series', 'payment', 'contact', 'profile']) await db.schema.dropTable(`engagement_records_${table}`).execute();
}

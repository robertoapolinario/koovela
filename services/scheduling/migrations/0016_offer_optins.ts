import { sql, type Kysely } from 'kysely';

/**
 * Consentimento para ofertas de horário com desconto (spec 014, US5; data-model.md; REQ-FIL-040 a 042). Expand: só
 * tabela nova no schema do tenant. Sem linha, a pessoa não aceitou. WhatsApp fica de fora: é proibido para promoção
 * (CONST 5). Provisória até a spec 028 levar o consentimento para `engagement_marketing_consent`.
 */
export const phase = 'expand';

const id = 'binary(16)';
const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_offer_optin')
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('channel', 'varchar(16)', (c) => c.notNull())
    .addColumn('text_version', 'varchar(40)', (c) => c.notNull())
    .addColumn('device', 'varchar(16)', (c) => c.notNull())
    .addColumn('opted_in_at', dt, (c) => c.notNull())
    .addColumn('opted_out_at', dt)
    .addPrimaryKeyConstraint('sched_offer_optin_pk', ['consumer_id', 'business_id', 'channel'])
    .addCheckConstraint('chk_offer_optin_channel', sql`channel IN ('push', 'sms', 'email')`)
    .execute();
  await db.schema.createIndex('sched_offer_optin_biz_idx').on('scheduling_offer_optin').columns(['business_id', 'opted_out_at']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_offer_optin').ifExists().execute();
}

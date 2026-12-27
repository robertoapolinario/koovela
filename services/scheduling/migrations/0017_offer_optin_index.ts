import type { Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

/**
 * De que negócios são os consentimentos de oferta de um consumidor (spec 014, US5; REQ-FIL-060): o perfil junta
 * vários negócios, e a rota do consumidor não traz tenant. Só identificadores; nenhum tenant lê esta tabela.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_offer_optin_index')
    .addColumn('consumer_id', 'binary(16)', (c) => c.notNull())
    .addColumn('business_id', 'binary(16)', (c) => c.notNull())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull())
    .addPrimaryKeyConstraint('sched_offer_optin_idx_pk', ['consumer_id', 'business_id'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_offer_optin_index').ifExists().execute();
}

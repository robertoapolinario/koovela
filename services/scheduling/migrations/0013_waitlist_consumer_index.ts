import type { Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

/**
 * De que tenants são as entradas de fila de um consumidor (spec 014): "Minha fila" junta vários negócios, e a
 * rota do consumidor não traz tenant. Só identificadores, sem dado pessoal; nenhum tenant lê esta tabela.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('scheduling_waitlist_consumer_index')
    .addColumn('consumer_id', 'binary(16)', (c) => c.notNull())
    .addColumn('entry_id', 'binary(16)', (c) => c.notNull())
    .addColumn('tenant_id', 'binary(16)', (c) => c.notNull())
    .addPrimaryKeyConstraint('sched_waitlist_cons_pk', ['consumer_id', 'entry_id'])
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('scheduling_waitlist_consumer_index').ifExists().execute();
}

import { sql, type Kysely } from 'kysely';

/** Resultados do horário ocioso (spec 014, US6; REQ-FIL-052): ofertas de uma filial pelo dia do envio, sem ler a tabela toda. */
export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_slot_offer ADD INDEX sched_offer_branch_sent_idx (branch_id, kind, sent_at), ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE scheduling_slot_offer DROP INDEX sched_offer_branch_sent_idx, ALGORITHM=INPLACE, LOCK=NONE`.execute(db);
}

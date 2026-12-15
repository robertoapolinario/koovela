import type { Kysely } from 'kysely';
import { buildJournalEntry } from '../ledger/journal.ts';

export async function releasePendingProfessionalSplits(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  professionalId: string,
  payeeId: string,
): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const pending = await trx
      .selectFrom('payments_split_part')
      .select(['id', 'amount_cents'])
      .where('role', '=', 'professional')
      .where('owner_ref', '=', professionalId)
      .where('status', '=', 'pending_professional')
      .forUpdate()
      .execute();

    for (const part of pending) {
      const amount = BigInt(part.amount_cents);
      void amount;
      void buildJournalEntry;
      await trx
        .updateTable('payments_split_part')
        .set({ status: 'settled', payee_id: payeeId })
        .where('id', '=', part.id)
        .execute();


    }
    return pending.length;
  });
}

import type { Transaction } from 'kysely';
import type { NotificationTenantDb } from '../db.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

/**
 * Aplica o evento uma vez, na mesma transação do registro em `notification_inbox`. É o `processOnce` do
 * outbox para o schema do tenant, que ali só é resolvido nas consultas montadas pelo Kysely.
 */
export async function applyOnce(
  spaces: NotificationSpaces,
  event: { readonly tenantId: string; readonly consumer: string; readonly eventId: string },
  effect: (trx: Transaction<NotificationTenantDb>) => Promise<string | null>,
): Promise<string | null> {
  return spaces.tenant(event.tenantId).transaction().execute(async (trx) => {
    const r = await trx.insertInto('notification_inbox').ignore().values({ consumer: event.consumer, event_id: event.eventId }).executeTakeFirst();
    return Number(r.numInsertedOrUpdatedRows ?? 0n) === 0 ? null : effect(trx);
  });
}

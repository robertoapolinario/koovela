import type { Transaction } from 'kysely';
import type { EngagementTenantDb } from '../db.ts';
import type { EngagementSpaces } from '../tenant-db.ts';

/**
 * Aplica o evento uma vez, na mesma transação do registro em `engagement_inbox`. É o `processOnce` do
 * outbox para o schema do tenant, que ali só é resolvido nas consultas montadas pelo Kysely.
 * `false` se o evento já tinha sido aplicado.
 */
export async function applyOnce(
  spaces: EngagementSpaces,
  event: { readonly tenantId: string; readonly consumer: string; readonly eventId: string },
  effect: (trx: Transaction<EngagementTenantDb>) => Promise<void>,
): Promise<boolean> {
  return spaces.tenant(event.tenantId).transaction().execute(async (trx) => {
    const r = await trx.insertInto('engagement_inbox').ignore().values({ consumer: event.consumer, event_id: event.eventId }).executeTakeFirst();
    if (Number(r.numInsertedOrUpdatedRows ?? 0n) === 0) return false;
    await effect(trx);
    return true;
  });
}

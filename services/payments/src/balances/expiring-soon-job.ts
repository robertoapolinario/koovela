import { randomUUID } from 'node:crypto';
import type { DomainJob } from '@koovela/platform-runtime';
import { parseSchemaName } from '@koovela/platform-tenancy';
import { sql, type Kysely } from 'kysely';
import { sharedSpaces } from '../tenant-db.ts';
import { expireAccount } from './ledger.ts';

/** Aviso com 7 dias de antecedência (REQ-CAT-046 da 006). */
export const EXPIRING_SOON_DAYS = 7;
const DAY_MS = 86_400_000;
const BATCH = 500;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

/**
 * Sessões a vencer (spec 012 US8, T065): para cada conta com sessões restantes que vencem nos próximos 7
 * dias, publica uma vez `payments.balance.expiring_soon.v1` pelo outbox. A marca
 * `expiring_notified_for = expires_at` muda na mesma transação do evento, então o aviso é único por conta
 * e data de vencimento (uma nova validade gera um novo aviso).
 */
export async function notifyExpiringSoon(db: Db, input: { readonly tenantId: string; readonly now: Date }): Promise<number> {
  const until = new Date(input.now.getTime() + EXPIRING_SOON_DAYS * DAY_MS);
  const due = await db
    .selectFrom('payments_balance_account')
    .select(['account_id', 'consumer_id', 'balance', 'expires_at'])
    .where('expires_at', '>', input.now)
    .where('expires_at', '<=', until)
    .where('balance', '>', 0)
    .where((eb) => eb.or([eb('expiring_notified_for', 'is', null), eb('expiring_notified_for', '<>', eb.ref('expires_at'))]))
    .limit(BATCH)
    .execute();

  let sent = 0;
  for (const acc of due) {
    const expiresAt = new Date(acc.expires_at as Date);
    const done = await db.transaction().execute(async (trx) => {
      const r = await trx
        .updateTable('payments_balance_account')
        .set({ expiring_notified_for: expiresAt })
        .where('account_id', '=', acc.account_id)
        .where('expires_at', '=', expiresAt)
        .where((eb) => eb.or([eb('expiring_notified_for', 'is', null), eb('expiring_notified_for', '<>', expiresAt)]))
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) return false;
      const eventType = 'payments.balance.expiring_soon.v1';
      await trx
        .insertInto('payments_outbox')
        .values({
          event_id: randomUUID(),
          event_type: eventType,
          exchange: 'payments.events',
          routing_key: eventType,
          payload: JSON.stringify({
            event_type: eventType,
            tenant_id: input.tenantId,
            data: { account_id: acc.account_id, consumer_id: acc.consumer_id, remaining: Number(acc.balance), expires_at: expiresAt.toISOString() },
          }),
          headers: JSON.stringify({ 'x-tenant-id': input.tenantId }),
        })
        .execute();
      return true;
    });
    if (done) sent += 1;
  }
  return sent;
}

/** Vence as sessões livres das contas cuja validade passou (`expire` no livro). */
export async function expireOverdueBalances(db: Db, now: Date, tenantId?: string): Promise<number> {
  const overdue = await db
    .selectFrom('payments_balance_account')
    .select('account_id')
    .where('expires_at', '<=', now)
    .where(sql<boolean>`balance > reserved`)
    .limit(BATCH)
    .execute();
  for (const acc of overdue) await expireAccount(db, acc.account_id as string, now, tenantId ? { tenantId } : undefined);
  return overdue.length;
}

const missingTable = (e: { code?: string }): boolean => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR';

/** Job diário no `workers`: aviso de sessões a vencer e vencimento das que passaram da validade. */
export function balancesDailyJob(tenantDb: (tenantId: string) => Db = (t) => sharedSpaces().tenant(t)): DomainJob {
  return {
    name: 'payments-balances-daily',
    everyMs: DAY_MS,
    run: async (db) => {
      const rows = await sql<{ s: string }>`SELECT SCHEMA_NAME AS s FROM information_schema.SCHEMATA WHERE SCHEMA_NAME LIKE 't\\_%'`.execute(db as Db);
      const now = new Date();
      let total = 0;
      for (const { s } of rows.rows) {
        const tenantId = parseSchemaName(s);
        if (!tenantId) continue;
        const tdb = tenantDb(tenantId);
        try {
          total += await expireOverdueBalances(tdb, now, tenantId);
          total += await notifyExpiringSoon(tdb, { tenantId, now });
        } catch (e) {
          if (!missingTable(e as { code?: string })) throw e;
        }
      }
      return total;
    },
  };
}

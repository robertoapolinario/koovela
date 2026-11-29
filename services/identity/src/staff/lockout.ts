import { sql, type Kysely, type Transaction } from 'kysely';
import type { IdentityDb } from '../db.ts';
import { recordLockout } from '../metrics.ts';

/**
 * Bloqueio da conta de equipe (spec 003, T051; REQ-IDN-026; data-model.md
 * `staff_account.failed_logins`, `staff_account.locked_until`): 10 falhas seguidas → 15 min de
 * bloqueio e aviso por e-mail ao titular; acerto zera o contador.
 */
export const MAX_FAILURES = 10;
export const LOCK_MS = 15 * 60_000;

export const isLocked = (row: { readonly locked_until: Date | null }, now: Date): boolean => Boolean(row.locked_until && row.locked_until.getTime() > now.getTime());

/** Soma uma falha; devolve `true` quando esta falha bloqueou a conta. */
export async function recordFailure(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, accountId: Buffer, now: Date): Promise<boolean> {
  await trx.updateTable('identity_staff_account').set({ failed_logins: sql<number>`failed_logins + 1`, updated_at: now }).where('account_id', '=', accountId).execute();
  const r = await trx.selectFrom('identity_staff_account').select('failed_logins').where('account_id', '=', accountId).executeTakeFirstOrThrow();
  if (Number(r.failed_logins) < MAX_FAILURES) return false;
  await trx.updateTable('identity_staff_account').set({ failed_logins: 0, locked_until: new Date(now.getTime() + LOCK_MS), updated_at: now }).where('account_id', '=', accountId).execute();
  recordLockout();
  return true;
}

export async function resetFailures(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, accountId: Buffer, now: Date): Promise<void> {
  await trx.updateTable('identity_staff_account').set({ failed_logins: 0, locked_until: null, updated_at: now }).where('account_id', '=', accountId).execute();
}

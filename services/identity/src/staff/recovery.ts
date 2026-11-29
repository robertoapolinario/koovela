import { randomInt } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { hashSecret, verifySecret } from './password.ts';

/**
 * Códigos de recuperação (spec 003, T052; REQ-IDN-027; data-model.md `recovery_code.*`): 10 por
 * conta, 10 caracteres de um alfabeto sem ambiguidade, guardados com argon2id e de uso único. Gerar
 * de novo apaga os anteriores. Sem códigos, a recuperação é pelo suporte (ação privilegiada).
 */
export const RECOVERY_COUNT = 10;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export const newRecoveryCode = (): string => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const normalize = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, '');

export async function issueRecoveryCodes(trx: Transaction<IdentityDb>, accountId: Buffer): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_COUNT }, newRecoveryCode);
  await trx.deleteFrom('identity_recovery_code').where('account_id', '=', accountId).execute();
  const hashes = await Promise.all(codes.map(hashSecret));
  await trx.insertInto('identity_recovery_code').values(hashes.map((code_hash) => ({ code_id: uuidToBin(newId()), account_id: accountId, code_hash, used_at: null }))).execute();
  return codes;
}

/** Consome um código válido (uso único). */
export async function useRecoveryCode(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, accountId: Buffer, code: string, now: Date): Promise<boolean> {
  const c = normalize(code);
  if (c.length !== 10) return false;
  const rows = await trx.selectFrom('identity_recovery_code').select(['code_id', 'code_hash']).where('account_id', '=', accountId).where('used_at', 'is', null).execute();
  for (const r of rows) {
    if (await verifySecret(r.code_hash, c)) {
      const u = await trx.updateTable('identity_recovery_code').set({ used_at: now }).where('code_id', '=', r.code_id).where('used_at', 'is', null).executeTakeFirst();
      return Number(u.numUpdatedRows) === 1;
    }
  }
  return false;
}

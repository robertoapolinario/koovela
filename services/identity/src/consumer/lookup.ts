import type { Kysely } from 'kysely';
import { normalizePhone } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';

/**
 * Busca interna de consumidor pelo HMAC do celular E.164 (spec 009; research R7):
 * usada pelo agendamento manual (P05) sem devolver nenhuma PII além de `{ consumer_id }`.
 */
export async function lookupConsumerByPhone(
  deps: { readonly db: Kysely<IdentityDb>; readonly crypto: IdentityCrypto },
  rawPhone: string,
): Promise<{ consumer_id: string }> {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new AppError('identity.phone_invalid', 400);
  const phoneHmac = deps.crypto.hash('phone', phone);
  const row = await deps.db
    .selectFrom('identity_consumer')
    .select('consumer_id')
    .where('phone_hmac', '=', phoneHmac)
    .executeTakeFirst();
  if (!row) throw new AppError('platform.not_found', 404);
  return { consumer_id: binToUuid(row.consumer_id) };
}

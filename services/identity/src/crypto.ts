import type { Kysely } from 'kysely';
import { decrypt, encrypt, hmacOf, openKeyring, randomDek, wrapDek, type HmacKeys, type HmacKind, type Keyring } from '@koovela/platform-crypto';
import type { IdentityDb, Sealed } from './db.ts';

/**
 * Cifra por campo do `identity` (spec 003, research R9): abre as DEKs de `identity_crypto_key` com a
 * KEK e, no primeiro uso, cadastra a versão 1. O contexto da coluna (`tabela.coluna`) vai como AAD.
 */
export interface IdentityCrypto {
  readonly ring: Keyring;
  readonly hmac: HmacKeys;
  seal(column: string, value: string): Sealed;
  open(column: string, value: Sealed): string;
  hash(kind: HmacKind, normalized: string): Buffer;
}

export async function openIdentityCrypto(db: Kysely<IdentityDb>, kek: Buffer, hmac: HmacKeys): Promise<IdentityCrypto> {
  let stored = await db.selectFrom('identity_crypto_key').select(['version', 'wrapped_dek']).execute();
  if (stored.length === 0) {
    await db.insertInto('identity_crypto_key').values({ version: 1, wrapped_dek: wrapDek(kek, randomDek()) }).onDuplicateKeyUpdate({ version: 1 }).execute();
    stored = await db.selectFrom('identity_crypto_key').select(['version', 'wrapped_dek']).execute();
  }
  const ring = openKeyring(
    kek,
    stored.map((s) => ({ version: Number(s.version), wrapped: s.wrapped_dek })),
  );
  return {
    ring,
    hmac,
    seal: (column, value) => encrypt(ring, value, column),
    open: (column, value) => decrypt(ring, value, column),
    hash: (kind, normalized) => hmacOf(hmac, kind, normalized),
  };
}

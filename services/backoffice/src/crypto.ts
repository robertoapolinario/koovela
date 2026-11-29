import type { Kysely } from 'kysely';
import { decrypt, encrypt, kekFrom, openKeyring, randomDek, wrapDek, type Keyring } from '@koovela/platform-crypto';
import { loadKeys } from '@koovela/platform-config';
import type { BackofficeDb } from './db.ts';

/**
 * Cifra por campo do `backoffice` (nomes e e-mails de exibição da trilha e a chave de cada
 * exportação; data-model.md 🔒), com o anel de DEKs próprio em `backoffice_crypto_key`, cifradas pela
 * KEK do OCI Vault (spec 003, research R9). O AAD é o nome da coluna.
 */
export interface BackofficeCrypto {
  readonly ring: Keyring;
  seal(column: string, value: string): string;
  open(column: string, value: string): string;
}

export async function openBackofficeCrypto(db: Kysely<BackofficeDb>, kek: Buffer): Promise<BackofficeCrypto> {
  let stored = await db.selectFrom('backoffice_crypto_key').select(['version', 'wrapped_dek']).execute();
  if (stored.length === 0) {
    await db.insertInto('backoffice_crypto_key').values({ version: 1, wrapped_dek: wrapDek(kek, randomDek()) }).onDuplicateKeyUpdate({ version: 1 }).execute();
    stored = await db.selectFrom('backoffice_crypto_key').select(['version', 'wrapped_dek']).execute();
  }
  const ring = openKeyring(kek, stored.map((s) => ({ version: Number(s.version), wrapped: s.wrapped_dek })));
  return { ring, seal: (column, value) => encrypt(ring, value, column), open: (column, value) => decrypt(ring, value, column) };
}

const cache = new WeakMap<Kysely<BackofficeDb>, Promise<BackofficeCrypto>>();
export function cryptoFor(db: Kysely<BackofficeDb>): Promise<BackofficeCrypto> {
  let c = cache.get(db);
  if (!c) {
    const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV']);
    c = openBackofficeCrypto(db, kekFrom({ CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF, CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL, KOOVELA_ENV: String(cfg.KOOVELA_ENV) }));
    c.catch(() => cache.delete(db));
    cache.set(db, c);
  }
  return c;
}

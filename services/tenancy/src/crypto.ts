import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import { decrypt, encrypt, hmacKeysFrom, hmacOf, kekFrom, openKeyring, randomDek, wrapDek, type HmacKeys, type Keyring } from '@koovela/platform-crypto';
import type { TenancyDb } from './db.ts';

/**
 * Cifra por campo do `tenancy` (spec 005; CONST IV; data-model.md 🔒): documento, endereço, telefone,
 * IP e aparelho do aceite. Anel de DEKs em `koovela_platform.tenancy_crypto_key`, cifradas pela KEK
 * do OCI Vault (research R9 da 003). O AAD é `tabela.coluna`. O documento tem HMAC de busca (🔎).
 */
export interface TenancyCrypto {
  readonly ring: Keyring;
  seal(column: string, value: string): string;
  open(column: string, value: string): string;
  documentHmac(document: string): Buffer;
}

export async function openTenancyCrypto(db: Kysely<TenancyDb>, kek: Buffer, hmac: HmacKeys): Promise<TenancyCrypto> {
  let stored = await db.selectFrom('tenancy_crypto_key').select(['version', 'wrapped_dek']).execute();
  if (stored.length === 0) {
    await db.insertInto('tenancy_crypto_key').values({ version: 1, wrapped_dek: wrapDek(kek, randomDek()) }).onDuplicateKeyUpdate({ version: 1 }).execute();
    stored = await db.selectFrom('tenancy_crypto_key').select(['version', 'wrapped_dek']).execute();
  }
  const ring = openKeyring(kek, stored.map((s) => ({ version: Number(s.version), wrapped: s.wrapped_dek })));
  return {
    ring,
    seal: (column, value) => encrypt(ring, value, column),
    open: (column, value) => decrypt(ring, value, column),
    documentHmac: (document) => hmacOf(hmac, 'cpf', document.replace(/\D/g, '')),
  };
}

const cache = new WeakMap<Kysely<TenancyDb>, Promise<TenancyCrypto>>();
export function cryptoFor(db: Kysely<TenancyDb>): Promise<TenancyCrypto> {
  let c = cache.get(db);
  if (!c) {
    const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV', 'HMAC_KEY_PHONE', 'HMAC_KEY_EMAIL', 'HMAC_KEY_CPF', 'HMAC_KEY_OTP']);
    c = openTenancyCrypto(
      db,
      kekFrom({ CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF, CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL, KOOVELA_ENV: String(cfg.KOOVELA_ENV) }),
      hmacKeysFrom({ HMAC_KEY_PHONE: cfg.HMAC_KEY_PHONE, HMAC_KEY_EMAIL: cfg.HMAC_KEY_EMAIL, HMAC_KEY_CPF: cfg.HMAC_KEY_CPF, HMAC_KEY_OTP: cfg.HMAC_KEY_OTP }),
    );
    c.catch(() => cache.delete(db));
    cache.set(db, c);
  }
  return c;
}

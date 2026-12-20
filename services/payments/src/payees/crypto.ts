import { createHash } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';
import { decrypt, encrypt, isEnvelope, kekFrom, randomDek, type Keyring } from '@koovela/platform-crypto';

/**
 * Cifra por campo de dados pessoais/bancários de `payments_payee` (CONST IV/XII; T017/T073):
 * AES-256-GCM envelope (`kv<v>.<nonce>.<ct>`) via `@koovela/platform-crypto`, amarrado por AAD
 * à coluna correspondente (`payments_payee.holder_document`, `payments_payee.bank_account`,
 * `payments_payee.pending_bank_account`).
 *
 * Lê `CRYPTO_KEK_REF`, `CRYPTO_KEK_LOCAL` e `KOOVELA_ENV` exclusivamente via `loadKeys` (padrão de
 * `identity`, `scheduling`, `tenancy` e `backoffice`). Falha fechado sempre que `KOOVELA_ENV` estiver
 * indefinida/inválida ou fora de `local`/`test` sem `CRYPTO_KEK_REF` (nunca assume `'local'` nem gera
 * chave efêmera se `KOOVELA_ENV` não for explicitamente `'local'` ou `'test'`).
 */
export type PayeeEncryptedColumn =
  | 'payments_payee.holder_document'
  | 'payments_payee.bank_account'
  | 'payments_payee.pending_bank_account';

let ephemeralTestKek: Buffer | undefined;

function resolveKek(): Buffer {
  const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV']);
  const env = String(cfg.KOOVELA_ENV);

  if (cfg.CRYPTO_KEK_REF || cfg.CRYPTO_KEK_LOCAL) {
    return kekFrom({
      CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF,
      CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL,
      KOOVELA_ENV: env,
    });
  }

  if (env === 'local' || env === 'test') {
    ephemeralTestKek ??= randomDek();
    return ephemeralTestKek;
  }

  // Fails closed outside local/test when no KEK is configured.
  return kekFrom({
    CRYPTO_KEK_REF: undefined,
    CRYPTO_KEK_LOCAL: undefined,
    KOOVELA_ENV: env,
  });
}

function payeeKeyring(): Keyring {
  const kek = resolveKek();
  const dek = createHash('sha256').update(kek).update('payments:payee:v1').digest();
  return { current: 1, deks: new Map([[1, dek]]) };
}

export function sealPayeeField(plain: string, aad: PayeeEncryptedColumn): string {
  return encrypt(payeeKeyring(), plain, aad);
}

export function openPayeeField(stored: string | Buffer, aad: PayeeEncryptedColumn): string {
  const text = typeof stored === 'string' ? stored : stored.toString('utf8');
  if (!isEnvelope(text)) {
    throw new Error(`Invalid encrypted envelope for ${aad}`);
  }
  return decrypt(payeeKeyring(), text, aad);
}

export function isPayeeEnvelope(stored: string | Buffer): boolean {
  const text = typeof stored === 'string' ? stored : stored.toString('utf8');
  return isEnvelope(text);
}

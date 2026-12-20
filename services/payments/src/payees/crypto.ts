import { createHash } from 'node:crypto';
import { decrypt, encrypt, isEnvelope, kekFrom, randomDek, type Keyring } from '@koovela/platform-crypto';

/**
 * Cifra por campo de dados pessoais/bancários de `payments_payee` (CONST IV; T017/T073):
 * AES-256-GCM envelope (`kv<v>.<nonce>.<ct>`) via `@koovela/platform-crypto`, amarrado por AAD
 * à coluna correspondente (`payments_payee.holder_document`, `payments_payee.bank_account`,
 * `payments_payee.pending_bank_account`).
 *
 * Sem chave hardcoded: usa `CRYPTO_KEK_REF` (Vault) ou `CRYPTO_KEK_LOCAL` (somente `local`/`test`).
 * Em `local`/`test` sem variáveis configuradas (ex.: testes unitários/Testcontainers isolados), gera
 * uma chave efêmera aleatória por processo via `randomDek()`. Em qualquer outro ambiente, falha fechado.
 */
export type PayeeEncryptedColumn =
  | 'payments_payee.holder_document'
  | 'payments_payee.bank_account'
  | 'payments_payee.pending_bank_account';

let ephemeralTestKek: Buffer | undefined;

function resolveKek(): Buffer {
  const ref = process.env.CRYPTO_KEK_REF;
  const local = process.env.CRYPTO_KEK_LOCAL;
  const env = process.env.KOOVELA_ENV ?? 'local';

  if (ref || local) {
    return kekFrom({
      CRYPTO_KEK_REF: ref,
      CRYPTO_KEK_LOCAL: local,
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

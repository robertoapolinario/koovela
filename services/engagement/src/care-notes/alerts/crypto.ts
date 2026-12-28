import { loadKeys } from '@koovela/platform-config';
import { decrypt, encrypt, kekFrom, randomDek, unwrapDek, wrapDek, type Keyring } from '@koovela/platform-crypto';
import { newId } from '@koovela/platform-outbox';

/**
 * Cifra por envelope com chave por alerta (`engagement_care_alert_key`) para permitir
 * crypto-shredding sem expor texto em claro no banco (spec 020 US3; REQ-ANO-012/052).
 */
export interface AlertRecordKey {
  readonly keyRef: string;
  readonly dek: Buffer;
  readonly wrappedDek: string;
}

const SINGLE_KEY_VER = 1;

function ringOf(dek: Buffer): Keyring {
  return { current: SINGLE_KEY_VER, deks: new Map([[SINGLE_KEY_VER, dek]]) };
}

export function createAlertKey(kek: Buffer): AlertRecordKey {
  const dek = randomDek();
  return { keyRef: newId(), dek, wrappedDek: wrapDek(kek, dek) };
}

export function openAlertKey(kek: Buffer, wrappedDek: string): Buffer {
  return unwrapDek(kek, wrappedDek);
}

export function sealAlertText(dek: Buffer, plaintext: string, aad: string): string {
  return encrypt(ringOf(dek), plaintext, aad);
}

export function openAlertText(dek: Buffer, sealed: string, aad: string): string {
  return decrypt(ringOf(dek), sealed, aad);
}

let cachedKek: Buffer | undefined;

export function careAlertsKekFromConfig(): Buffer {
  if (cachedKek) return cachedKek;
  const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV']);
  cachedKek = kekFrom({
    CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF,
    CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL,
    KOOVELA_ENV: String(cfg.KOOVELA_ENV),
  });
  return cachedKek;
}

export function testCareAlertsKek(): Buffer {
  return Buffer.alloc(32, 0x23);
}

import { createHash } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';
import { decrypt, encrypt, isEnvelope, kekFrom, type Keyring } from '@koovela/platform-crypto';

/**
 * Cifra por campo de `scheduling_appointment.note` (spec 009, T007/T014; REQ-AGE-018):
 * AES-256-GCM envelope (`kv<v>.<nonce>.<ct>`) amarrado por AAD à coluna (`scheduling_appointment.note`).
 */
export interface NoteCrypto {
  seal(value: string): string;
  open(sealed: string): string;
}

export function noteCryptoFromKek(kek: Buffer): NoteCrypto {
  const dek = createHash('sha256').update(kek).update('scheduling:note:v1').digest();
  const ring: Keyring = { current: 1, deks: new Map([[1, dek]]) };
  return {
    seal: (value) => encrypt(ring, value, 'scheduling_appointment.note'),
    open: (sealed) => (isEnvelope(sealed) ? decrypt(ring, sealed, 'scheduling_appointment.note') : sealed),
  };
}

let cached: NoteCrypto | undefined;
export function noteCryptoFromConfig(): NoteCrypto {
  if (cached) return cached;
  const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV']);
  const kek = kekFrom({
    CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF,
    CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL,
    KOOVELA_ENV: String(cfg.KOOVELA_ENV),
  });
  cached = noteCryptoFromKek(kek);
  return cached;
}

export function testNoteCrypto(): NoteCrypto {
  return noteCryptoFromKek(Buffer.alloc(32, 7));
}

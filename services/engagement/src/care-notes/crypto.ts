import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';
import { decrypt, encrypt, kekFrom, randomDek, unwrapDek, wrapDek, type Keyring } from '@koovela/platform-crypto';
import { newId } from '@koovela/platform-outbox';

/**
 * Cifra por envelope com chave por registro (`engagement_care_note_key`) para permitir
 * crypto-shredding de anotações, versões, adendos e fotos (spec 020, T007; REQ-ANO-012/052).
 */
export interface RecordKey {
  readonly keyRef: string;
  readonly dek: Buffer;
  readonly wrappedDek: string;
}

const SINGLE_KEY_VER = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function ringOf(dek: Buffer): Keyring {
  return { current: SINGLE_KEY_VER, deks: new Map([[SINGLE_KEY_VER, dek]]) };
}

export function createRecordKey(kek: Buffer): RecordKey {
  const dek = randomDek();
  return {
    keyRef: newId(),
    dek,
    wrappedDek: wrapDek(kek, dek),
  };
}

export function openRecordKey(kek: Buffer, wrappedDek: string): Buffer {
  return unwrapDek(kek, wrappedDek);
}

export function sealWithDek(dek: Buffer, plaintext: string, aad: string): string {
  return encrypt(ringOf(dek), plaintext, aad);
}

export function openWithDek(dek: Buffer, sealed: string, aad: string): string {
  return decrypt(ringOf(dek), sealed, aad);
}

/** Envelope binário AES-256-GCM para fotos cifradas: `nonce(12) | ciphertext | tag(16)`. */
export function sealBytesWithDek(dek: Buffer, plain: Buffer, aad: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', dek, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([nonce, ct]);
}

export function openBytesWithDek(dek: Buffer, sealed: Buffer, aad: string): Buffer {
  if (sealed.length < NONCE_BYTES + TAG_BYTES) {
    throw new Error('foto cifrada em formato inválido');
  }
  const nonce = sealed.subarray(0, NONCE_BYTES);
  const rest = sealed.subarray(NONCE_BYTES);
  const tag = rest.subarray(rest.length - TAG_BYTES);
  const ct = rest.subarray(0, rest.length - TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', dek, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

let cachedKek: Buffer | undefined;

export function careNotesKekFromConfig(): Buffer {
  if (cachedKek) return cachedKek;
  const cfg = loadKeys(['CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'KOOVELA_ENV']);
  cachedKek = kekFrom({
    CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF,
    CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL,
    KOOVELA_ENV: String(cfg.KOOVELA_ENV),
  });
  return cachedKek;
}

export function testCareNotesKek(): Buffer {
  return Buffer.alloc(32, 0x20);
}

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { currentDek, dekFor, type Keyring } from './keys.ts';

/**
 * Cifra por campo (spec 003, research R9; REQ-IDN-004; CONST IV): AES-256-GCM com envelope. Cada
 * valor guarda `{key_version, nonce, ciphertext}` num texto compacto
 * `kv<versão>.<nonce base64url>.<ciphertext+tag base64url>`, que cabe numa coluna `VARCHAR`/`TEXT`.
 * O `aad` (ex.: `identity_consumer.phone`) amarra o valor à coluna: copiar a cifra para outra
 * coluna não decifra.
 */
export interface Envelope {
  readonly key_version: number;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
}

const FORMAT = /^kv(\d{1,6})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;
const TAG = 16;

export const isEnvelope = (v: unknown): v is string => typeof v === 'string' && FORMAT.test(v);

export function parseEnvelope(sealed: string): Envelope {
  const m = FORMAT.exec(sealed);
  if (!m) throw Object.assign(new Error('valor cifrado em formato inválido'), { code: 'crypto_invalid_envelope' });
  return { key_version: Number(m[1]), nonce: Buffer.from(m[2] as string, 'base64url'), ciphertext: Buffer.from(m[3] as string, 'base64url') };
}

export function encrypt(ring: Keyring, plaintext: string, aad = ''): string {
  const { version, dek } = currentDek(ring);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `kv${version}.${nonce.toString('base64url')}.${ct.toString('base64url')}`;
}

export function decrypt(ring: Keyring, sealed: string, aad = ''): string {
  const env = parseEnvelope(sealed);
  const decipher = createDecipheriv('aes-256-gcm', dekFor(ring, env.key_version), env.nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(env.ciphertext.subarray(env.ciphertext.length - TAG));
  return Buffer.concat([decipher.update(env.ciphertext.subarray(0, env.ciphertext.length - TAG)), decipher.final()]).toString('utf8');
}

/** Versão da DEK com que o valor foi cifrado (rotação em lote: reescrever os de versão antiga). */
export const keyVersionOf = (sealed: string): number => parseEnvelope(sealed).key_version;

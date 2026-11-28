import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Chaves da cifra por campo (spec 003, research R9). Uma DEK (chave de dados) por domínio e versão,
 * guardada só cifrada pela KEK (chave mestra do OCI Vault; em dev, `CRYPTO_KEK_LOCAL`). O `Keyring`
 * em memória tem as DEKs abertas de todas as versões (para ler) e a versão atual (para escrever).
 * Rotação: `rotate` cria a versão seguinte; o job em lote (`reencrypt`) reescreve os valores antigos.
 */
export interface Keyring {
  readonly current: number;
  readonly deks: ReadonlyMap<number, Buffer>;
}

/** DEK cifrada pela KEK: `nonce.ciphertext+tag` em base64url. */
export function wrapDek(kek: Buffer, dek: Buffer): string {
  if (kek.length !== 32 || dek.length !== 32) throw new Error('KEK e DEK têm 32 bytes');
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kek, nonce);
  c.setAAD(Buffer.from('koovela-dek'));
  const ct = Buffer.concat([c.update(dek), c.final(), c.getAuthTag()]);
  return `${nonce.toString('base64url')}.${ct.toString('base64url')}`;
}

export function unwrapDek(kek: Buffer, wrapped: string): Buffer {
  const [n, c] = wrapped.split('.') as [string, string];
  const ct = Buffer.from(c, 'base64url');
  const d = createDecipheriv('aes-256-gcm', kek, Buffer.from(n, 'base64url'));
  d.setAAD(Buffer.from('koovela-dek'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
}

/** DEK nova (32 bytes aleatórios). */
export const randomDek = (): Buffer => randomBytes(32);

/** Keyring novo, com uma DEK na versão 1 (testes e primeiro uso). */
export function createKeyring(_kek: Buffer): Keyring {
  return { current: 1, deks: new Map([[1, randomBytes(32)]]) };
}

export function rotate(ring: Keyring, _kek: Buffer): Keyring {
  const next = ring.current + 1;
  return { current: next, deks: new Map([...ring.deks, [next, randomBytes(32)]]) };
}

/** Keyring a partir das DEKs guardadas (versão → DEK cifrada pela KEK). */
export function openKeyring(kek: Buffer, stored: readonly { readonly version: number; readonly wrapped: string }[]): Keyring {
  if (stored.length === 0) throw new Error('nenhuma DEK cadastrada');
  const deks = new Map(stored.map((s) => [s.version, unwrapDek(kek, s.wrapped)] as const));
  return { current: Math.max(...deks.keys()), deks };
}

export function currentDek(ring: Keyring): { version: number; dek: Buffer } {
  return { version: ring.current, dek: dekFor(ring, ring.current) };
}

export function dekFor(ring: Keyring, version: number): Buffer {
  const dek = ring.deks.get(version);
  if (!dek) throw Object.assign(new Error(`DEK v${version} indisponível`), { code: 'crypto_unknown_key_version' });
  return dek;
}

/** A KEK da configuração: `CRYPTO_KEK_REF` (Vault) ou, só em dev/CI, `CRYPTO_KEK_LOCAL`. */
export function kekFrom(cfg: { readonly CRYPTO_KEK_REF?: string | undefined; readonly CRYPTO_KEK_LOCAL?: string | undefined; readonly KOOVELA_ENV: string }): Buffer {
  const raw = cfg.CRYPTO_KEK_REF ?? (['local', 'test'].includes(cfg.KOOVELA_ENV) ? cfg.CRYPTO_KEK_LOCAL : undefined);
  if (!raw) throw new Error('KEK ausente: CRYPTO_KEK_REF (ou CRYPTO_KEK_LOCAL só em local/test)');
  const kek = Buffer.from(raw, 'base64');
  if (kek.length !== 32) throw new Error('KEK com tamanho inválido');
  return kek;
}

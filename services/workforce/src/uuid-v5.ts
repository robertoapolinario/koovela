import { createHash } from 'node:crypto';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';

/** UUIDv5 (RFC 9562) determinístico para atores de sistema e seeds idempotentes. */
export function uuidV5(name: string, namespace = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d'): string {
  const h = createHash('sha1').update(Buffer.concat([uuidToBin(namespace), Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  h[6] = ((h[6] as number) & 0x0f) | 0x50;
  h[8] = ((h[8] as number) & 0x3f) | 0x80;
  return binToUuid(h);
}

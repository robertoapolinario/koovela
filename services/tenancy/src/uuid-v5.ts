import { createHash } from 'node:crypto';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';

/** UUIDv5 (RFC 9562) de um nome num namespace: id estável para ator que não é UUID (ex.: `cli`). */
export function uuidV5(name: string, namespace = '6c1b6a37-6a0f-5f2e-9f4a-0d6f1b2c3a4d'): string {
  const h = createHash('sha1').update(Buffer.concat([uuidToBin(namespace), Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  h[6] = ((h[6] as number) & 0x0f) | 0x50;
  h[8] = ((h[8] as number) & 0x3f) | 0x80;
  return binToUuid(h);
}

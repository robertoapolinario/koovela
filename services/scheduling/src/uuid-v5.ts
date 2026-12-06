import { createHash } from 'node:crypto';

const NS = Buffer.from('6ba7b8109dad11d180b400c04fd430c8', 'hex');

/** UUIDv5 determinístico (RFC 4122) para ids técnicos não-UUID no envelope/auditoria. */
export function uuidV5(name: string): string {
  const h = createHash('sha1').update(NS).update(name).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

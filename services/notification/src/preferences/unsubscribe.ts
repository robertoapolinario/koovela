import { createHmac, timingSafeEqual } from 'node:crypto';

export function signUnsubscribeToken(consumerId: string, group: string, secret: string): string {
  const payload = `${consumerId}:${group}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifyUnsubscribeToken(token: string, secret: string): { consumerId: string; group: string } | null {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length !== 3) return null;
    const [consumerId, group, sig] = parts as [string, string, string];
    const expected = createHmac('sha256', secret).update(`${consumerId}:${group}`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { consumerId, group };
  } catch {
    return null;
  }
}

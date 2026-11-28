import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { testSigningKey } from '../__tests__/identity-env.ts';
import { IDLE_TIMEOUT_MS, idleExpiresAt } from './policy.ts';
import { ACCESS_TTL_SECONDS, hashRefresh, jwksOf, newRefreshToken, signAccess, verifyAccess } from './tokens.ts';

// T009 — JWT Ed25519 e refresh só como hash (REQ-IDN-030). A reutilização: sessions.int.test.ts.
const key = testSigningKey('k1');
const resolve = async (kid: string | undefined) => (kid === 'k1' ? key.publicKey : undefined);

describe('access token', () => {
  it('Ed25519 com sub, sid, kind, tid e auth_time, sem papéis, por 15 min', async () => {
    const now = new Date('2026-11-28T12:00:00Z');
    const sid = newId();
    const token = await signAccess(key, { sub: newId(), sid, kind: 'staff', tid: newId(), auth_time: now.getTime() / 1000 }, { now });
    const [h, p] = token.split('.') as [string, string];
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'EdDSA', kid: 'k1', typ: 'JWT' });
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString()) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['aud', 'auth_time', 'exp', 'iat', 'iss', 'kind', 'sid', 'sub', 'tid']);
    expect((payload.exp as number) - (payload.iat as number)).toBe(ACCESS_TTL_SECONDS);
    expect(ACCESS_TTL_SECONDS).toBe(900);
    const claims = await verifyAccess(token, resolve, now);
    expect(claims).toMatchObject({ sid, kind: 'staff' });
    await expect(verifyAccess(token, resolve, new Date(now.getTime() + 901_000))).rejects.toThrow();
  });

  it('assinatura de outra chave, kid desconhecido ou token adulterado são recusados', async () => {
    const other = testSigningKey('k1');
    const forged = await signAccess(other, { sub: newId(), sid: newId(), kind: 'consumer', auth_time: 1 });
    await expect(verifyAccess(forged, resolve)).rejects.toThrow();
    const unknownKid = await signAccess(testSigningKey('k9'), { sub: newId(), sid: newId(), kind: 'consumer', auth_time: 1 });
    await expect(verifyAccess(unknownKid, resolve)).rejects.toThrow();
    const ok = await signAccess(key, { sub: newId(), sid: newId(), kind: 'consumer', auth_time: 1 });
    const [h, , s] = ok.split('.');
    const tampered = `${h}.${Buffer.from(JSON.stringify({ sub: 'x', sid: 'y', kind: 'platform_admin', auth_time: 1 })).toString('base64url')}.${s}`;
    await expect(verifyAccess(tampered, resolve)).rejects.toThrow();
  });

  it('JWKS público só com a chave pública', async () => {
    const jwks = await jwksOf([key]);
    expect(jwks.keys).toEqual([expect.objectContaining({ kty: 'OKP', crv: 'Ed25519', kid: 'k1', alg: 'EdDSA', use: 'sig' })]);
    expect(jwks.keys[0]).not.toHaveProperty('d');
  });
});

describe('refresh token e duração', () => {
  it('opaco de 256 bits, guardado só como hash', () => {
    const r = newRefreshToken();
    expect(Buffer.from(r.token, 'base64url')).toHaveLength(32);
    expect(r.hash).toEqual(hashRefresh(r.token));
    expect(r.hash.toString('hex')).not.toContain(Buffer.from(r.token, 'base64url').toString('hex'));
  });

  it('inatividade por superfície (REQ-IDN-031)', () => {
    const day = 86_400_000;
    expect(IDLE_TIMEOUT_MS).toEqual({ consumer_app: 90 * day, consumer_web: 30 * day, tenant_web: 12 * 3_600_000, pro_app: 30 * day, admin_web: 8 * 3_600_000 });
    const t = new Date('2026-01-01T00:00:00Z');
    expect(idleExpiresAt('admin_web', t).toISOString()).toBe('2026-01-01T08:00:00.000Z');
  });
});

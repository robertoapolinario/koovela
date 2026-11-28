import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { testSigningKey } from './__tests__/identity-env.ts';
import { identityPlugin } from './plugin.ts';

// T014 — JWKS interno para o gateway: só chaves públicas, todas as vigentes.
describe('JWKS do identity', () => {
  it('publica as chaves públicas Ed25519 com kid', async () => {
    const app = Fastify();
    await app.register(identityPlugin, { db: undefined as never, signingKeys: [testSigningKey('k2'), testSigningKey('k1')] });
    const res = await app.inject({ url: '/v1/internal/identity/jwks' });
    expect(res.statusCode).toBe(200);
    const { keys } = res.json() as { keys: { kid: string; kty: string; d?: string }[] };
    expect(keys.map((k) => k.kid)).toEqual(['k2', 'k1']);
    expect(keys.every((k) => k.kty === 'OKP' && k.d === undefined)).toBe(true);
  });
});

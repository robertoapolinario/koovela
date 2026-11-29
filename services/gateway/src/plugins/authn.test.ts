import { generateKeyPairSync } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { exportJWK, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { AppError, toProblem } from '@koovela/platform-errors';
import { t } from '@koovela/i18n';
import { AUDIENCE, ISSUER } from '@koovela/platform-authz';
import { currentActor } from '@koovela/platform-tenancy';
import { authnPlugin, type AuthnOptions } from './authn.ts';

// T010 — JWT inválido → 401; sessão em sess:revoked:{sid} → 401 na requisição seguinte; JWKS em cache.
const SUB = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const SID = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e2a';
const TID = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e3b';
const k1 = generateKeyPairSync('ed25519');
const k2 = generateKeyPairSync('ed25519');

async function token(opts: { key?: typeof k1.privateKey; kid?: string; claims?: Record<string, unknown>; exp?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ sid: SID, kind: 'staff', tid: TID, auth_time: now, ...opts.claims })
    .setProtectedHeader({ alg: 'EdDSA', kid: opts.kid ?? 'k1' })
    .setSubject(SUB)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(opts.exp ?? now + 900)
    .sign(opts.key ?? k1.privateKey);
}

async function app(over: Partial<AuthnOptions> = {}) {
  let fetches = 0;
  const revoked = new Set<string>();
  const a: FastifyInstance = Fastify();
  a.setErrorHandler((err, req, reply) => {
    const e = err instanceof AppError ? err : new AppError('platform.internal_error', 500);
    void reply.status(e.status).send(toProblem(e, req.id, t, req.url));
  });
  await a.register(authnPlugin, {
    jwks: async () => {
      fetches++;
      return { keys: [{ ...(await exportJWK(k1.publicKey)), kid: 'k1' }] };
    },
    revoked: { exists: async (key) => (revoked.has(key) ? 1 : 0) },
    ...over,
  });
  a.get('/eu', async (req) => ({ actor: req.actor ?? null, ctx: currentActor() ?? null }));
  return { a, revoked, fetches: () => fetches };
}

describe('authn no gateway', () => {
  it('sem credencial: segue anônimo (a autorização decide se a ação é pública)', async () => {
    const { a } = await app();
    expect((await a.inject({ url: '/eu' })).json()).toEqual({ actor: null, ctx: null });
  });

  it('JWT válido (Bearer ou cookie kv_at) vira o ator da requisição e do contexto', async () => {
    const { a } = await app();
    const jwt = await token();
    const bearer = (await a.inject({ url: '/eu', headers: { authorization: `Bearer ${jwt}` } })).json();
    expect(bearer.actor).toMatchObject({ kind: 'staff', subject_id: SUB, session_id: SID, tenant_id: TID });
    expect(bearer.ctx).toEqual(bearer.actor);
    expect((await a.inject({ url: '/eu', cookies: { kv_at: jwt } })).json().actor).toMatchObject({ session_id: SID });
  });

  it.each([
    ['assinado por outra chave', () => token({ key: k2.privateKey })],
    ['expirado', () => token({ exp: Math.floor(Date.now() / 1000) - 10 })],
    ['kind desconhecido', () => token({ claims: { kind: 'root' } })],
    ['malformado', async () => 'abc.def.ghi'],
  ])('JWT %s → 401 identity.token_invalid', async (_n, make) => {
    const { a } = await app();
    const res = await a.inject({ url: '/eu', headers: { authorization: `Bearer ${await make()}` } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'identity.token_invalid' });
  });

  it('sessão revogada → 401 na requisição seguinte, mesmo com o JWT ainda no prazo', async () => {
    const { a, revoked } = await app();
    const jwt = await token();
    expect((await a.inject({ url: '/eu', headers: { authorization: `Bearer ${jwt}` } })).statusCode).toBe(200);
    revoked.add(`sess:revoked:${SID}`);
    const res = await a.inject({ url: '/eu', headers: { authorization: `Bearer ${jwt}` } });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'identity.session_revoked' });
  });

  it('JWKS em cache: uma busca para muitas requisições; kid novo força uma nova busca (com intervalo mínimo)', async () => {
    const limited = await app();
    await limited.a.inject({ url: '/eu', headers: { authorization: `Bearer ${await token({ kid: 'k9' })}` } });
    await limited.a.inject({ url: '/eu', headers: { authorization: `Bearer ${await token({ kid: 'k8' })}` } });
    expect(limited.fetches()).toBe(1); // dois kids falsos em 30 s: uma busca só
    const { a, fetches } = await app({ refetchIntervalMs: 0 });
    const jwt = await token();
    for (let i = 0; i < 20; i++) await a.inject({ url: '/eu', headers: { authorization: `Bearer ${jwt}` } });
    expect(fetches()).toBe(1);
    await a.inject({ url: '/eu', headers: { authorization: `Bearer ${await token({ kid: 'k9' })}` } });
    expect(fetches()).toBe(2);
  });
});

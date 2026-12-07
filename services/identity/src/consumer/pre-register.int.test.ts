import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { identityPlugin } from '../plugin.ts';
import { verifyOtpAndSignIn } from './stage1.ts';
import { issueChallenge } from '../otp/challenge.ts';

// T091 — pré-cadastro pela equipe (spec 009, REQ-AGE-041/042).
let env: IdentityEnv;
const TOKEN = 't'.repeat(40);
const TENANT_A = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
const TENANT_B = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e02';
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

async function app() {
  const a = Fastify();
  await a.register(identityPlugin, { db: env.db, crypto: env.crypto, signingKeys: [env.key], revoked: env.revoked, serviceToken: TOKEN, webhookSecret: 'w'.repeat(20) });
  return a;
}
const pre = async (a: Awaited<ReturnType<typeof app>>, payload: Record<string, unknown>, token = TOKEN) =>
  a.inject({ method: 'POST', url: '/v1/internal/identity/consumers/pre-register', payload, headers: { authorization: `Bearer ${token}` } });

describe('pré-cadastro do consumidor', () => {
  it('só com a credencial de serviço', async () => {
    const a = await app();
    expect((await pre(a, { name: 'Bia', phone: '+5511931110000', tenant_id: TENANT_A }, 'x'.repeat(40))).statusCode).toBe(401);
  });

  it('cria em pre_registered, sem sessão; dois tenants apontam para o mesmo consumer_id', async () => {
    const a = await app();
    const r1 = await pre(a, { name: 'Bia', phone: '(11) 93111-0001', tenant_id: TENANT_A });
    expect(r1.statusCode).toBe(200);
    const r2 = await pre(a, { name: 'Beatriz Outra', phone: '+5511931110001', tenant_id: TENANT_B });
    expect(r2.json()).toEqual({ consumer_id: r1.json<{ consumer_id: string }>().consumer_id });
    const row = await env.db.selectFrom('identity_consumer').select(['state', 'name']).where('phone_hmac', '=', env.crypto.hash('phone', '+5511931110001')).executeTakeFirstOrThrow();
    expect(row.state).toBe('pre_registered');
    // O segundo tenant não sobrescreve o nome do primeiro.
    expect(env.crypto.open('identity_consumer.name', row.name)).toBe('Bia');
    expect(await env.db.selectFrom('identity_session').select('session_id').execute()).toHaveLength(0);
    const ev = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.consumer.pre_registered.v1').execute();
    expect(ev).toHaveLength(1);
  });

  it('o OTP do mesmo celular assume a conta (mesmo consumer_id, active, nome da pessoa)', async () => {
    const a = await app();
    const { consumer_id } = (await pre(a, { name: 'Caio', phone: '+5511931110002', tenant_id: TENANT_A })).json<{ consumer_id: string }>();
    const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511931110002', purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Caio Souza' });
    const r = await verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: c.challengeId, code: c.code, surface: 'consumer_web' });
    expect(r.consumer_id).toBe(consumer_id);
    const row = await env.db.selectFrom('identity_consumer').select(['state', 'name']).where('phone_hmac', '=', env.crypto.hash('phone', '+5511931110002')).executeTakeFirstOrThrow();
    expect(row.state).toBe('active');
    expect(env.crypto.open('identity_consumer.name', row.name)).toBe('Caio Souza');
    // Depois de ativo, novo pré-cadastro só devolve o id.
    expect((await pre(a, { name: 'Outro', phone: '+5511931110002', tenant_id: TENANT_B })).json()).toEqual({ consumer_id });
    // Busca por telefone HMAC devolve apenas consumer_id e 404 quando não encontrado (spec 009).
    const unauth = await a.inject({ method: 'POST', url: '/v1/internal/identity/consumers/lookup-by-phone', payload: { phone: '+5511931110002' }, headers: { authorization: `Bearer ${'x'.repeat(40)}` } });
    expect(unauth.statusCode).toBe(401);
    const found = await a.inject({ method: 'POST', url: '/v1/internal/identity/consumers/lookup-by-phone', payload: { phone: '+5511931110002' }, headers: { authorization: `Bearer ${TOKEN}` } });
    expect(found.statusCode).toBe(200);
    expect(found.json()).toEqual({ consumer_id });
    const missing = await a.inject({ method: 'POST', url: '/v1/internal/identity/consumers/lookup-by-phone', payload: { phone: '+5511999998888' }, headers: { authorization: `Bearer ${TOKEN}` } });
    expect(missing.statusCode).toBe(404);
  });
});

import { generateKeyPairSync, sign, type JsonWebKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildGateway } from '../app.ts';
import type { CfAccessOptions } from './cf-access.ts';

// T071/T069 — /v1/admin/tenancy só com o JWT do Cloudflare Access da aplicação de operação (REQ-TEN-052).
const TEAM = 'koovela.cloudflareaccess.com';
const AUD = 'a'.repeat(64);
const SUB = '7b1e5a9c-3d2f-4e8a-9b6c-1f0e2d3c4b5a';
const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as JsonWebKey), kid: 'k1' };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(claims: Record<string, unknown>, opts: { kid?: string; key?: typeof privateKey; alg?: string } = {}) {
  const head = b64({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const body = b64({ iss: `https://${TEAM}`, aud: [AUD], sub: SUB, email: 'ana@koovela.com', exp: NOW / 1000 + 300, iat: NOW / 1000, ...claims });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString('base64url')}`;
}

function fakeCore() {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  const f = (async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', headers: init?.headers as Record<string, string>, ...(typeof init?.body === 'string' ? { body: init.body } : {}) });
    return new Response(JSON.stringify({ items: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetch: f };
}

async function gateway(access: Partial<CfAccessOptions> | undefined, env: 'test' | 'staging' = 'staging') {
  const core = fakeCore();
  const app = await buildGateway({
    env,
    version: 't',
    corsAllowedOrigins: env === 'staging' ? ['https://admin.staging.koovela.com'] : [],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    admin: {
      coreUrl: 'http://core:8080',
      serviceToken: 't'.repeat(40),
      access: access ? { teamDomain: TEAM, audience: AUD, jwks: async () => ({ keys: [jwk] }), now: () => NOW, ...access } : undefined,
      fetch: core.fetch,
    },
  });
  return { app, core };
}

describe('Cloudflare Access na API de operação', () => {
  it('JWT válido → repassa ao core com o sub como operador, a credencial de serviço e o IP do cliente', async () => {
    const { app, core } = await gateway({});
    const res = await app.inject({
      method: 'POST',
      url: '/v1/admin/tenancy/actions',
      headers: { 'cf-access-jwt-assertion': jwt({}), 'cf-connecting-ip': '203.0.113.7', authorization: 'Bearer do-cliente', 'idempotency-key': 'k1', 'content-type': 'application/json' },
      payload: { action: 'suspend', tenant_id: 'x', justification: 'pedido do cliente' },
    });
    expect(res.statusCode).toBe(200);
    expect(core.calls[0]).toMatchObject({ url: 'http://core:8080/v1/admin/tenancy/actions', method: 'POST' });
    expect(core.calls[0]?.headers).toMatchObject({ authorization: `Bearer ${'t'.repeat(40)}`, 'x-koovela-operator': SUB, 'x-koovela-client-ip': '203.0.113.7', 'idempotency-key': 'k1' });
    expect(JSON.stringify(core.calls[0]?.headers)).not.toContain('ana@koovela.com');
    expect(JSON.parse(core.calls[0]?.body as string)).toEqual({ action: 'suspend', tenant_id: 'x', justification: 'pedido do cliente' });
  });

  it.each([
    ['sem JWT', undefined],
    ['assinatura de outra chave', jwt({}, { key: other.privateKey })],
    ['kid desconhecido', jwt({}, { kid: 'k2' })],
    ['algoritmo none', jwt({}, { alg: 'none' })],
    ['outra audiência', jwt({ aud: ['b'.repeat(64)] })],
    ['outro emissor', jwt({ iss: 'https://outro.cloudflareaccess.com' })],
    ['expirado', jwt({ exp: NOW / 1000 - 3600 })],
    ['malformado', 'abc.def'],
  ])('%s → 403 platform.access_denied, nada chega ao core', async (_n, token) => {
    const { app, core } = await gateway({});
    const res = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: token ? { 'cf-access-jwt-assertion': token } : {} });
    expect(res.statusCode).toBe(403);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ code: 'platform.access_denied' });
    expect(core.calls).toEqual([]);
  });

  it('com grupo exigido, membro fora do grupo SRE → 403', async () => {
    const { app, core } = await gateway({ requiredGroup: 'sre' });
    expect((await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { 'cf-access-jwt-assertion': jwt({ groups: ['suporte'] }) } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { 'cf-access-jwt-assertion': jwt({ groups: ['sre'] }) } })).statusCode).toBe(200);
    expect(core.calls).toHaveLength(1);
  });

  it('staging sem Access configurado → fechado; test aceita o operador de desenvolvimento', async () => {
    const closed = await gateway(undefined, 'staging');
    expect((await closed.app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { 'x-koovela-dev-operator': 'dev' } })).statusCode).toBe(403);
    const dev = await gateway(undefined, 'test');
    expect((await dev.app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants', headers: { 'x-koovela-dev-operator': 'dev' } })).statusCode).toBe(200);
    expect(dev.core.calls[0]?.headers['x-koovela-operator']).toBe('dev');
  });

  it('só /v1/admin/tenancy: /v1/internal continua 404 na borda', async () => {
    const { app } = await gateway({});
    expect((await app.inject({ method: 'GET', url: '/v1/internal/tenancy/tenants/x', headers: { 'cf-access-jwt-assertion': jwt({}) } })).statusCode).toBe(404);
  });
});

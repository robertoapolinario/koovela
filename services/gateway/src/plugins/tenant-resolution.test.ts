import { describe, expect, it } from 'vitest';
import { buildGateway } from '../app.ts';
import { slugOf } from './tenant-resolution.ts';

// T058 — tenant só da credencial (equipe e suporte) ou do slug (consumidor e público); o do cliente é descartado.
const TA = '0190f0a1-0000-7000-8000-00000000000a';
const TB = '0190f0a1-0000-7000-8000-00000000000b';
const actorFor = (kind: string, tid?: string) => ({ kind, subject_id: '0190f0a1-0000-7000-8000-0000000000c1', session_id: '0190f0a1-0000-7000-8000-0000000000d1', auth_time: 1, ...(tid ? { tenant_id: tid } : {}) });

async function gw(actor: Record<string, unknown> | null) {
  const forwarded: Record<string, string>[] = [];
  const f = (async (_u: URL | string, init: RequestInit = {}) => {
    forwarded.push(init.headers as Record<string, string>);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const app = await buildGateway({
    version: 't',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
    tenants: { lookupSlug: async (s) => (s === 'salao-a' ? { tenant_id: TA, state: 'active' } : s === 'bloqueado' ? { tenant_id: TB, state: 'blocked' } : s === 'salao-antigo' ? { tenant_id: TA, state: 'redirect', redirect_to: 'salao-a' } : undefined) },
    core: { coreUrl: 'http://core:3000', fetch: f, gatewayToken: 'g'.repeat(40) },
  });
  // O authn de verdade valida JWT; aqui o ator é posto direto, depois dele.
  app.addHook('onRequest', async (req) => {
    if (actor) req.actor = actor as never;
  });
  return { app, forwarded };
}

describe('resolução de tenant na borda', () => {
  it('equipe: tenant do token; o X-Tenant-Id e o tenant_id do cliente não contam', async () => {
    const { app, forwarded } = await gw(actorFor('staff', TA));
    await app.inject({ method: 'POST', url: `/v1/tenant/team/invitations?tenant_id=${TB}`, headers: { 'x-tenant-id': TB }, payload: { tenant_id: TB, email: 'x@y.z', role: 'professional' } });
    expect(forwarded[0]?.['x-tenant-id']).toBe(TA);
  });

  it('suporte: tenant da sessão de suporte no token', async () => {
    const { app, forwarded } = await gw(actorFor('support', TB));
    await app.inject({ url: '/v1/tenant/support-sessions/active' });
    expect(forwarded[0]?.['x-tenant-id']).toBe(TB);
  });

  it('consumidor e público: tenant do slug pela projeção; desconhecido ou bloqueado → 404', async () => {
    const { app, forwarded } = await gw(actorFor('consumer'));
    await app.inject({ url: '/v1/public/salao-a/services', headers: { 'x-tenant-id': TB } });
    expect(forwarded[0]?.['x-tenant-id']).toBe(TA);
    expect((await app.inject({ url: '/v1/public/nao-existe/services' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/v1/consumer/businesses/bloqueado/appointments' })).statusCode).toBe(404);
  });

  it('consumidor fora de rota de estabelecimento: sem tenant, mesmo mandando um', async () => {
    const { app, forwarded } = await gw(actorFor('consumer'));
    await app.inject({ url: '/v1/consumer/me', headers: { 'x-tenant-id': TB } });
    expect(forwarded[0]?.['x-tenant-id']).toBeUndefined();
  });

  it('slug trocado pelo Suporte: 301 permanente para o atual, com o resto do caminho e a query (spec 005, T018)', async () => {
    const { app, forwarded } = await gw(null);
    const r = await app.inject({ url: '/v1/public/salao-antigo?branch=centro&src=qr' });
    expect(r.statusCode).toBe(301);
    expect(r.headers.location).toBe('/v1/public/salao-a?branch=centro&src=qr');
    expect(forwarded).toHaveLength(0);
  });

  it('slugOf reconhece só as rotas de estabelecimento', () => {
    expect(slugOf('/v1/public/salao-a/services?x=1')).toBe('salao-a');
    expect(slugOf('/v1/consumer/businesses/salao-a')).toBe('salao-a');
    expect(slugOf('/v1/consumer/me')).toBeUndefined();
  });
});

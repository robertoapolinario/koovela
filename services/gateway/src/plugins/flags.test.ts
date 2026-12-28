import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ServerFlags, type FlagSnapshot } from '@koovela/platform-flags';
import type { ActorContext } from '@koovela/platform-tenancy';
import { flagsRoute } from './flags.ts';

// T030 — GET /v1/flags avalia pelo tenant da credencial ou do slug; sem tenant, a regra global;
// `tenant_id` enviado pelo cliente é ignorado; ETag funciona (REQ-FLG-004).
const A = '0190f0a1-0000-7000-8000-00000000000a';
const B = '0190f0a1-0000-7000-8000-00000000000b';
const snapshot: FlagSnapshot = {
  version: 'v7',
  environment: 'test',
  flags: {
    'platform.example_banner': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: false, include: [A] } },
    'payments.checkout_kill': { type: 'kill_switch', safe_value: true, client: true, state: 'active', config: { default: true } },
  },
};

async function app(actor: Partial<ActorContext> | null = null) {
  const flags = new ServerFlags({ get: async () => snapshot });
  await flags.refresh();
  const a = Fastify();
  a.decorateRequest('actor', null);
  a.addHook('onRequest', async (req) => {
    req.actor = actor ? ({ kind: 'staff', subject_id: B, session_id: B, auth_time: 0, ...actor } as ActorContext) : null;
  });
  await a.register(flagsRoute, { flags, lookupSlug: async (slug) => (slug === 'salao-a' ? { tenant_id: A, state: 'active' } : slug === 'bloqueado' ? { tenant_id: A, state: 'blocked' } : undefined) });
  return a;
}

describe('GET /v1/flags', () => {
  it('sem tenant: regra global', async () => {
    const r = await (await app()).inject({ url: '/v1/flags' });
    expect(r.json()).toEqual({ version: 'v7', flags: { 'catalog.enabled': false, 'discovery.home_tab': false, 'engagement.care_notes': false, 'engagement.reviews': false, 'notification.enabled': false, 'payments.checkout_kill': true, 'payments.enabled': false, 'platform.example_banner': false, 'scheduling.appointments': false, 'scheduling.engine': false, 'scheduling.idle': false, 'scheduling.policy': false, 'scheduling.series': false, 'scheduling.waitlist': false, 'tenancy.business_onboarding': false, 'workforce.enabled': false } });
  });

  it('página de estabelecimento: tenant do slug; slug bloqueado ou desconhecido → regra global', async () => {
    const a = await app();
    expect((await a.inject({ url: '/v1/flags?slug=salao-a' })).json().flags['platform.example_banner']).toBe(true);
    expect((await a.inject({ url: '/v1/flags?slug=bloqueado' })).json().flags['platform.example_banner']).toBe(false);
    expect((await a.inject({ url: '/v1/flags?slug=nao-existe' })).json().flags['platform.example_banner']).toBe(false);
  });

  it('equipe: tenant da credencial; tenant_id do cliente é ignorado', async () => {
    expect((await (await app({ tenant_id: A })).inject({ url: '/v1/flags' })).json().flags['platform.example_banner']).toBe(true);
    const r = await (await app({ tenant_id: B })).inject({ url: `/v1/flags?tenant_id=${A}`, headers: { 'x-tenant-id': A } });
    expect(r.json().flags['platform.example_banner']).toBe(false);
  });

  it('ETag: a mesma resposta volta 304', async () => {
    const a = await app();
    const first = await a.inject({ url: '/v1/flags?slug=salao-a' });
    const etag = first.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]{24}"$/);
    expect((await a.inject({ url: '/v1/flags?slug=salao-a', headers: { 'if-none-match': etag } })).statusCode).toBe(304);
    expect((await a.inject({ url: '/v1/flags', headers: { 'if-none-match': etag } })).statusCode).toBe(200);
  });
});

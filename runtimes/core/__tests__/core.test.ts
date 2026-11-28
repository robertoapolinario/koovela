import { describe, expect, it } from 'vitest';
import type { DomainModule } from '@koovela/platform-runtime';
import { selectDomains } from '@koovela/platform-runtime';
import { buildCore } from '../src/app.ts';

const fake = (name: string): DomainModule => ({
  name,
  hasOutbox: false,
  plugin: async (app) => {
    app.get(`/internal/${name}/hello`, async () => ({ name }));
  },
});

describe('runtime core', () => {
  it('carrega só os domínios listados', async () => {
    const registry = { a: async () => fake('a'), b: async () => fake('b') };
    const app = await buildCore(await selectDomains(registry, ['a']), () => ({}) as never);
    expect((await app.inject('/internal/a/hello')).statusCode).toBe(200);
    expect((await app.inject('/internal/b/hello')).statusCode).toBe(404);
    expect((await app.inject('/livez')).json()).toEqual({ status: 'ok', domains: ['a'] });
  });

  it('falha com domínio desconhecido', async () => {
    await expect(selectDomains({}, ['x'])).rejects.toThrow(/x/);
  });
});

describe('tenant vindo do gateway (spec 003, T060)', () => {
  it('X-Tenant-Id só vale com a credencial do gateway', async () => {
    const { currentContext } = await import('@koovela/platform-tenant-context');
    const T = '0190f0a1-0000-7000-8000-00000000000a';
    const probe = { name: 'probe', hasOutbox: false, plugin: async (app: import('fastify').FastifyInstance) => void app.get('/t', async () => ({ tenant: currentContext()?.tenant_id ?? null })) };
    const app = await buildCore([probe as never], () => undefined as never, undefined, { gatewayToken: 'g'.repeat(40) });
    expect((await app.inject({ url: '/t', headers: { 'x-tenant-id': T } })).json()).toEqual({ tenant: null });
    expect((await app.inject({ url: '/t', headers: { 'x-tenant-id': T, 'x-koovela-gateway-token': 'x'.repeat(40) } })).json()).toEqual({ tenant: null });
    expect((await app.inject({ url: '/t', headers: { 'x-tenant-id': T, 'x-koovela-gateway-token': 'g'.repeat(40) } })).json()).toEqual({ tenant: T });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';
import { httpCatalogClient } from './catalog.ts';
import { httpTenancyClient } from './tenancy.ts';

describe('scheduling HTTP clients para rotas públicas no core', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('isItemPubliclyVisible chama /v1/public/:slug/catalog/items/:kind/:id com x-tenant-id e x-koovela-gateway', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response(JSON.stringify({ kind: 'service', id: 'srv-1' }), { status: 200 });
      }),
    );

    const client = httpCatalogClient({ baseUrl: 'http://127.0.0.1:8080', token: () => 'cat-tok', gatewayToken: () => 'gw-tok' });
    const ok = await client.isItemPubliclyVisible({
      tenantId: '0190f0a1-0000-7000-8000-000000000001',
      slug: 'studio-teste',
      itemKind: 'service',
      itemId: '0190f0a1-0000-7000-8000-000000000002',
    });

    expect(ok).toBe(true);
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:8080/v1/public/studio-teste/catalog/items/service/0190f0a1-0000-7000-8000-000000000002',
    );
    expect(calls[0]?.headers['x-tenant-id']).toBe('0190f0a1-0000-7000-8000-000000000001');
    expect(calls[0]?.headers[GATEWAY_TOKEN_HEADER]).toBe('gw-tok');
  });

  it('getPublicBusiness envia x-tenant-id e x-koovela-gateway ao consultar o core', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
        return new Response(JSON.stringify({ business_id: 'b-1', name: 'Studio', slug: 'studio-teste', branches: [] }), { status: 200 });
      }),
    );

    const client = httpTenancyClient({ baseUrl: 'http://127.0.0.1:8080', token: () => 'ten-tok', gatewayToken: () => 'gw-tok' });
    const pub = await client.getPublicBusiness?.({
      tenantId: '0190f0a1-0000-7000-8000-000000000001',
      slug: 'studio-teste',
    });

    expect(pub?.name).toBe('Studio');
    expect(calls[0]?.url).toBe('http://127.0.0.1:8080/v1/public/studio-teste');
    expect(calls[0]?.headers['x-tenant-id']).toBe('0190f0a1-0000-7000-8000-000000000001');
    expect(calls[0]?.headers[GATEWAY_TOKEN_HEADER]).toBe('gw-tok');
  });
});

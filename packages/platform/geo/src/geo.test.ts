import { describe, expect, it } from 'vitest';
import { lookupCep } from './cep.ts';
import { geocode, neighborhoodCentroid, type GeoCache } from './geocode.ts';
import { intervalLimiter } from './rate-limit.ts';

// T008 — CEP pela BrasilAPI, geocodificação com cache e 1 req/s, falha → "marcar no mapa", e envio
// mínimo ao Nominatim: nunca complemento; com `neighborhood`, sem número (CONST IV, REQ-NEG-051).
const address = { cep: '01310100', street: 'Avenida Paulista', number: '1000', complement: 'Sala 42', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' };

function fakeNominatim(result: unknown = [{ lat: '-23.5614', lon: '-46.6559' }]) {
  const calls: { url: URL; at: number; headers: Headers }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: new URL(url), at: Date.now(), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { f, calls };
}
const memCache = (): GeoCache & { size(): number } => {
  const m = new Map<string, string>();
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), size: () => m.size };
};

describe('geo', () => {
  it('CEP pela BrasilAPI: só o CEP sai; CEP inexistente → null', async () => {
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      return url.endsWith('99999999') ? new Response('{}', { status: 404 }) : new Response(JSON.stringify({ street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' }), { status: 200 });
    }) as typeof fetch;
    expect(await lookupCep('01310-100', { baseUrl: 'https://brasilapi.test', fetch: f })).toEqual({ cep: '01310100', street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' });
    expect(await lookupCep('99999999', { baseUrl: 'https://brasilapi.test', fetch: f })).toBeNull();
    expect(urls[0]).toBe('https://brasilapi.test/api/cep/v2/01310100');
  });

  it('envio mínimo: nunca o complemento; com "só o bairro", também não o número', async () => {
    const n = fakeNominatim();
    const deps = { baseUrl: 'https://nominatim.test', userAgent: 'Koovela/1.0', limiter: intervalLimiter(0), fetch: n.f };
    await geocode(address, 'full', deps);
    await geocode(address, 'neighborhood', deps);
    const [full, hidden] = n.calls.map((c) => c.url);
    expect(full?.search).not.toMatch(/Sala|42/);
    expect(full?.searchParams.get('street')).toBe('1000 Avenida Paulista');
    expect(hidden?.searchParams.get('street')).toBe('Avenida Paulista');
    expect(hidden?.search).not.toMatch(/1000|Sala|42/);
    expect(n.calls[0]?.headers.get('user-agent')).toBe('Koovela/1.0');
    await geocode({ cep: '01310100', number: '100', city: 'São Paulo', state: 'SP' }, 'full', deps);
    expect(n.calls.at(-1)?.url.searchParams.get('street')).toBeNull();
  });

  it('cache: o mesmo endereço não volta ao Nominatim; 1 requisição por segundo', async () => {
    const n = fakeNominatim();
    const cache = memCache();
    const deps = { baseUrl: 'https://nominatim.test', userAgent: 'Koovela/1.0', limiter: intervalLimiter(1000), cache, fetch: n.f };
    const a = await geocode(address, 'full', deps);
    const b = await geocode(address, 'full', deps);
    expect(a).toEqual(b);
    expect(n.calls).toHaveLength(1);
    await Promise.all([geocode({ ...address, cep: '01310200' }, 'full', deps), neighborhoodCentroid(address, deps)]);
    const [, x, y] = n.calls.map((c) => c.at);
    expect((y as number) - (x as number)).toBeGreaterThanOrEqual(990);
  });

  it('sem resultado ou com falha → marcar no mapa', async () => {
    const none = fakeNominatim([]);
    expect(await geocode(address, 'full', { baseUrl: 'https://n.test', userAgent: 'K', limiter: intervalLimiter(0), fetch: none.f })).toEqual({ manual: true });
    const down = (async () => new Response('erro', { status: 503 })) as typeof fetch;
    expect(await geocode(address, 'full', { baseUrl: 'https://n.test', userAgent: 'K', limiter: intervalLimiter(0), fetch: down })).toEqual({ manual: true });
  });
});

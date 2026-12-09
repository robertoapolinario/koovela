import { describe, expect, it, vi } from 'vitest';
import { httpTenancyFallback } from './business-ref.ts';

describe('httpTenancyFallback', () => {
  it('resolve negócio e filiais por business_id e por slug via /v1/internal/tenancy/businesses/summary', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = vi.fn(async (input: string | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify({
          items: [
            {
              business_id: 'b-1',
              name: 'Barbearia Smoke',
              slug: 'barbearia-smoke',
              state: 'published',
              vertical_code: 'barbershop',
              price_display: 'public',
              branches: [{ branch_id: 'br-1', name: 'Matriz', slug: null, state: 'active' }],
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const fb = httpTenancyFallback({ baseUrl: 'http://127.0.0.1:8080', token: () => 'ten-tok', fetchFn });
    const byId = await fb.getBusiness('t-1', 'b-1');
    const bySlug = await fb.getBusinessBySlug('t-1', 'barbearia-smoke');
    const missing = await fb.getBusiness('t-1', 'b-999');

    expect(byId?.business).toEqual({
      business_id: 'b-1',
      slug: 'barbearia-smoke',
      vertical_code: 'barbershop',
      price_display: 'public',
      state: 'published',
    });
    expect(byId?.branches).toEqual([{ branch_id: 'br-1', business_id: 'b-1', name: 'Matriz', slug: null, state: 'active' }]);
    expect(bySlug?.business.business_id).toBe('b-1');
    expect(missing).toBeNull();
    expect(calls[0]?.url).toBe('http://127.0.0.1:8080/v1/internal/tenancy/businesses/summary');
    expect(calls[0]?.headers).toEqual({ authorization: 'Bearer ten-tok', 'x-tenant-id': 't-1' });
  });
});

import { describe, expect, it } from 'vitest';
import { httpPorts } from './ports.ts';

/** Quem aparece ao público: assinatura ativa, página publicada e fora da saúde (REQ-AVA-010 e 011). */
const business = (over: Record<string, unknown> = {}) => ({ business_id: 'b1', slug: 'salao', state: 'published', health_restrictions: false, ...over });
const storefront = (state: string | null, items: unknown[]) => {
  const doFetch = (async (url: string) => {
    if (!url.includes('/tenants/')) return new Response(JSON.stringify({ items }));
    return state === null ? new Response('{}', { status: 404 }) : new Response(JSON.stringify({ tenant_id: 't1', state }));
  }) as unknown as typeof fetch;
  return httpPorts({ baseUrl: 'http://core', tokens: { tenancy: 'tok' }, fetch: doFetch }).visibleBusinesses('t1');
};

describe('negócios visíveis ao público', () => {
  it('assinatura ativa e página publicada aparece', async () => {
    expect(await storefront('active', [business()])).toEqual([{ business_id: 'b1', slug: 'salao' }]);
  });

  it.each([
    ['tenant suspenso', 'suspended', business()],
    ['tenant desconhecido', null, business()],
    ['página em rascunho', 'active', business({ state: 'draft' })],
    ['página despublicada', 'active', business({ state: 'unpublished' })],
    ['negócio de saúde', 'active', business({ health_restrictions: true })],
    ['negócio sem a informação de saúde', 'active', business({ health_restrictions: undefined })],
  ])('%s não aparece', async (_name, state, item) => {
    expect(await storefront(state, [item])).toEqual([]);
  });
});

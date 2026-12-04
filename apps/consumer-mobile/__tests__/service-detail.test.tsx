import { renderRouter, screen } from 'expo-router/testing-library';

/** T046 — C04 catálogo público e C05 detalhe de serviço no consumer-mobile (estética vs saúde). */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

beforeEach(() => {
  global.fetch = jest.fn(async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/visits')) {
      return { status: 204, headers: new Headers(), json: async () => undefined } as unknown as Response;
    }
    if (u.pathname === '/v1/public/salao-agata/catalog') {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          price_display: 'public',
          groups: [
            {
              name: 'Cabelo',
              items: [{ kind: 'service', id: '0190f0a1-0000-7000-8000-0000000000e1', name: 'Corte', duration_min: 45, price: { amount_cents: 8000, currency: 'BRL' }, price_kind: 'fixed', photos: [] }],
            },
          ],
        }),
      } as unknown as Response;
    }
    if (u.pathname.includes('/catalog/items/service/')) {
      const health = u.pathname.includes('clinica-sorriso');
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          kind: 'service',
          id: '0190f0a1-0000-7000-8000-0000000000e1',
          name: health ? 'Consulta' : 'Corte',
          duration_min: 45,
          ...(health ? {} : { price: { amount_cents: 8000, currency: 'BRL' }, price_kind: 'fixed' }),
          photos: [],
          price_display: health ? 'never' : 'public',
          description: 'Atendimento detalhado.',
          branches: [{ branch_id: 'b1', name: 'Centro', slug: null }],
        }),
      } as unknown as Response;
    }
    if (u.pathname === '/v1/public/salao-agata') {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          status: 'published',
          name: 'Salão Ágata',
          description: '',
          vertical: { category: 'Salão' },
          price_display: 'public',
          health_deposit: null,
          branches: [{ branch_id: 'b1', name: 'Centro', address_display: 'Pinheiros, São Paulo/SP', opening_hours_summary: ['seg 09:00–18:00'] }],
        }),
      } as unknown as Response;
    }
    return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ status: 'ok', version: 't', checked_at: '', checks: [], version_flags: 'v', flags: {} }) } as unknown as Response;
  }) as unknown as typeof fetch;
});

it('C04 lista serviços do catálogo público e C05 exibe detalhe com preço em estética', async () => {
  await renderRouter('app', { initialUrl: '/salao-agata' });
  expect(await screen.findByTestId('public-catalog-item')).toBeTruthy();

  await renderRouter('app', { initialUrl: '/salao-agata/service/0190f0a1-0000-7000-8000-0000000000e1?kind=service' });
  expect(await screen.findByTestId('screen-C05')).toBeTruthy();
  expect(screen.getByTestId('c05-price')).toBeTruthy();
});

it('C05 de saúde omite preço e exibe aviso institucional', async () => {
  await renderRouter('app', { initialUrl: '/clinica-sorriso/service/0190f0a1-0000-7000-8000-0000000000e1?kind=service' });
  expect(await screen.findByTestId('screen-C05')).toBeTruthy();
  expect(screen.getByTestId('c05-no-price')).toBeTruthy();
  expect(screen.queryByTestId('c05-price')).toBeNull();
});

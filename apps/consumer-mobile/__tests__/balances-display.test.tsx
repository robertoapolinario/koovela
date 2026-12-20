import { renderRouter, screen } from 'expo-router/testing-library';

/** T058 / T079 — C04 exibe nome do pacote, disponíveis, reservadas, usadas e validade. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const json = (status: number, body: unknown) =>
  ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body }) as unknown as Response;

beforeEach(() => {
  global.fetch = jest.fn(async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/visits')) {
      return { status: 204, headers: new Headers(), json: async () => undefined } as unknown as Response;
    }
    if (u.pathname === '/v1/consumer/businesses/salao-agata/balances') {
      return json(200, {
        items: [
          {
            account_id: '01950000-0000-7000-8000-0000000000a1',
            package_name: 'Pacote 5 Escovas',
            balance: 4,
            reserved: 1,
            available: 3,
            used: 1,
            expires_at: '2027-06-30T15:00:00.000Z',
          },
          {
            account_id: '01950000-0000-7000-8000-0000000000a2',
            balance: 2,
            reserved: 0,
            available: 2,
            used: 0,
            expires_at: null,
          },
        ],
      });
    }
    if (u.pathname.startsWith('/v1/public/salao-agata/catalog')) {
      return json(200, { price_display: 'public', groups: [] });
    }
    if (u.pathname.startsWith('/v1/public/salao-agata/professionals')) {
      return json(200, { items: [] });
    }
    if (u.pathname.startsWith('/v1/public/')) {
      return json(200, {
        status: 'published',
        name: 'Salão Ágata',
        description: '',
        vertical: { category: 'Beleza' },
        price_display: 'public',
        health_deposit: null,
        branches: [
          {
            branch_id: 'b1',
            name: 'Unidade Centro',
            address_display: 'Centro',
            opening_hours_summary: ['seg 09:00–18:00'],
          },
        ],
      });
    }
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [], version_flags: 'v', flags: {} });
  }) as unknown as typeof fetch;
});

it('C04 exibe nome do pacote, disponíveis, reservadas, usadas e validade', async () => {
  await renderRouter('app', { initialUrl: '/salao-agata' });

  expect(await screen.findByTestId('my-balances')).toBeTruthy();
  const items = await screen.findAllByTestId('my-balance');
  expect(items).toHaveLength(2);

  expect(screen.getAllByTestId('my-balance-name')[0]).toHaveTextContent('Pacote 5 Escovas');
  expect(screen.getAllByTestId('my-balance-available')[0]).toHaveTextContent('3 de 4 sessões disponíveis');
  expect(screen.getAllByTestId('my-balance-reserved')[0]).toHaveTextContent('Reservadas: 1');
  expect(screen.getAllByTestId('my-balance-used')[0]).toHaveTextContent('Usadas: 1');
  expect(screen.getAllByTestId('my-balance-expiry')[0]).toHaveTextContent('Vencem em 30/06/2027');

  expect(screen.getAllByTestId('my-balance-name')[1]).toHaveTextContent('Pacote de sessões');
  expect(screen.getAllByTestId('my-balance-available')[1]).toHaveTextContent('2 de 2 sessões disponíveis');
  expect(screen.getAllByTestId('my-balance-reserved')[1]).toHaveTextContent('Reservadas: 0');
  expect(screen.getAllByTestId('my-balance-used')[1]).toHaveTextContent('Usadas: 0');
  expect(screen.getAllByTestId('my-balance-expiry')[1]).toHaveTextContent('Sem validade');
});

import { renderRouter, screen } from 'expo-router/testing-library';

/** T052 — C04 pelo link universal: dados públicos, saúde sem preço e com o sinal, indisponível neutro e visita com a origem. */
jest.mock('expo-secure-store', () => ({ AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1, setItemAsync: jest.fn(async () => undefined), getItemAsync: jest.fn(async () => null), deleteItemAsync: jest.fn(async () => undefined) }));

const visits: unknown[] = [];
const page = (slug: string) =>
  slug === 'despublicado'
    ? { status: 'unavailable' }
    : { status: 'published', name: 'Clínica Sorriso', description: '', vertical: { category: 'Odontologia' }, price_display: 'never', health_deposit: { amount_cents: 2500 }, branches: [{ branch_id: 'b1', name: 'Consultório', address_display: 'Bela Vista, São Paulo/SP', opening_hours_summary: ['seg 09:00–18:00'] }] };

beforeEach(() => {
  visits.length = 0;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/visits')) {
      visits.push(JSON.parse(String(init?.body ?? '{}')));
      return { status: 204, headers: new Headers(), json: async () => undefined } as unknown as Response;
    }
    const slug = u.pathname.split('/').pop() as string;
    if (u.pathname.startsWith('/v1/public/')) return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => page(slug) } as unknown as Response;
    return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ status: 'ok', version: 't', checked_at: '', checks: [], version_flags: 'v', flags: {} }) } as unknown as Response;
  }) as unknown as typeof fetch;
});

it('C04 de saúde: sem preço, com o sinal, e a visita conta como qr', async () => {
  await renderRouter('app', { initialUrl: '/clinica-sorriso?src=qr' });
  expect(await screen.findByTestId('screen-C04')).toBeTruthy();
  expect(screen.getByTestId('no-price')).toBeTruthy();
  expect(screen.getByTestId('health-deposit').props.children).toContain('R$');
  expect(screen.getAllByTestId('public-branch')).toHaveLength(1);
  expect(visits).toEqual([{ src: 'qr' }]);
});

it('C04 indisponível: mensagem neutra', async () => {
  await renderRouter('app', { initialUrl: '/despublicado' });
  expect(await screen.findByTestId('screen-C04-unavailable')).toBeTruthy();
});

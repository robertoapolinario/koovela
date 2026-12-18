import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const ACC = '01950000-0000-7000-8000-0000000000a1';

const json = (status: number, body: unknown) =>
  ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body }) as unknown as Response;

let draftBodies: Record<string, unknown>[] = [];

beforeEach(() => {
  draftBodies = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === '/v1/consumer/businesses/salao-agata/balances') {
      return json(200, { items: [{ account_id: ACC, balance: 4, reserved: 1, available: 3, expires_at: null }] });
    }
    if (u.pathname === '/v1/public/salao-agata/availability') {
      return json(200, {
        professionals: [{ professional_id: PRO, display_name: 'Camila' }],
        days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
      });
    }
    if (u.pathname === '/v1/consumer/businesses/salao-agata/appointments' || u.pathname === '/v1/public/salao-agata/appointments') {
      draftBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return json(201, {
        appointment_id: APPT,
        business_id: BIZ,
        branch_id: BR,
        item_kind: 'service',
        item_id: SV,
        state: 'RASCUNHO',
        business: { name: 'Salão Ágata', slug: 'salao-agata' },
        branch: { name: 'Centro', address_full: null, neighborhood: 'Centro' },
        service_name: 'Corte',
        professional: { professional_id: PRO, display_name: 'Camila' },
        start_at: '2026-08-10T14:00:00.000Z',
        end_at: '2026-08-10T14:30:00.000Z',
        timezone: 'America/Sao_Paulo',
        allowed_actions: [],
        payment_source: { kind: 'balance', account_id: ACC },
      });
    }
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [], version_flags: 'v', flags: {} });
  }) as unknown as typeof fetch;
});

it('C07 com saldo no estabelecimento oferece a sessão do pacote e o C08 mostra que não há cobrança (T057)', async () => {
  await renderRouter('app', { initialUrl: `/salao-agata/book?branch_id=${BR}&item_kind=service&item_id=${SV}` });

  const usePackage = await screen.findByTestId('c07-use-package');
  expect(usePackage).toHaveTextContent(/3 disponíveis/);
  await act(async () => {
    await fireEvent.press(usePackage);
  });
  await act(async () => {
    await fireEvent.press(await screen.findByTestId('c07-slot'));
  });

  expect(await screen.findByTestId('screen-C08')).toBeTruthy();
  expect(screen.getByTestId('c08-package-session')).toHaveTextContent(/sessão do seu pacote/);
  expect(draftBodies).toHaveLength(1);
  expect(draftBodies[0]).toMatchObject({ balance_account_id: ACC, item_id: SV });
});

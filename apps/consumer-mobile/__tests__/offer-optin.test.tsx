import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

/** Spec 014, US5 (REQ-FIL-040 a 042): a pergunta sobre ofertas na C12 e a seção "Ofertas" na C18, com a API simulada. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const APPOINTMENT = '01950000-0000-7000-8000-0000000000b1';
const BUSINESS = '01950000-0000-7000-8000-0000000000f1';
const appointment = {
  appointment_id: APPOINTMENT, business_id: BUSINESS, branch_id: BUSINESS, item_kind: 'service', item_id: BUSINESS, state: 'CONFIRMADO', service_name: 'Corte', professional: { professional_id: BUSINESS, display_name: 'Júlia Ramos' },
  start_at: '2026-11-28T13:30:00.000Z', end_at: '2026-11-28T14:00:00.000Z', timezone: 'America/Sao_Paulo', allowed_actions: [],
};
type Optin = { business_id: string; business_name: string; channels: string[] };
const none: Optin = { business_id: BUSINESS, business_name: 'Studio Bela', channels: [] };

function api({ ask = [none], profile = [] as Optin[], save = 200 } = {}) {
  const sent: unknown[] = [];
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body ?? {}) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname === '/v1/consumer/offer-optins') {
      if ((init?.method ?? 'GET') === 'GET') return res(200, { items: searchParams.has('business_id') ? ask : profile });
      const body = JSON.parse(String(init?.body)) as { channels: string[] };
      sent.push(body);
      return save === 200 ? res(200, { ...none, channels: body.channels }) : res(save, { code: 'platform.unavailable' });
    }
    if (pathname === `/v1/consumer/appointments/${APPOINTMENT}`) return res(200, appointment);
    if (pathname === '/v1/flags') return res(200, { version: 'v1', flags: {} });
    return res(200, { items: [], days: [], groups: [] });
  }) as unknown as typeof fetch;
  return sent;
}
const go = (url: string) => act(async () => void renderRouter('./app', { initialUrl: url }));
const press = (label: string) => act(async () => void fireEvent.press(screen.getByRole('button', { name: label })));

it('logo depois de confirmar, aceita ofertas pelo canal escolhido, sem canal marcado antes', async () => {
  const sent = api();
  await go(`/appointments/${APPOINTMENT}?confirmed=1`);
  expect(await screen.findByText('Quer saber quando sobrar horário com desconto?')).toBeTruthy();
  for (const name of ['Push', 'SMS', 'E-mail']) expect(screen.getByRole('button', { name, selected: false })).toBeTruthy();
  expect(screen.queryByText('WhatsApp')).toBeNull();
  await press('Quero receber');
  expect(screen.getByText('Escolha por onde quer receber.')).toBeTruthy();
  expect(sent).toEqual([]);
  await press('SMS');
  await press('Quero receber');
  expect(await screen.findByText('Combinado. Para sair, desligue as ofertas em Perfil, Notificações.')).toBeTruthy();
  expect(sent).toEqual([{ business_id: BUSINESS, channels: ['sms'], text_version: 'offers-confirmation-1', device: 'consumer_app' }]);
});

it('"Não, obrigado" fecha a pergunta e nada é registrado', async () => {
  const sent = api();
  await go(`/appointments/${APPOINTMENT}?confirmed=1`);
  await screen.findByTestId('c12-offer-optin');
  await press('Não, obrigado');
  expect(screen.queryByTestId('c12-offer-optin')).toBeNull();
  expect(sent).toEqual([]);
});

it.each([
  ['ao reabrir o agendamento depois', '', [none]],
  ['em saúde ou com a função desligada', '?confirmed=1', []],
  ['a quem já aceitou', '?confirmed=1', [{ ...none, channels: ['push'] }]],
])('não pergunta %s', async (_case, query, ask) => {
  api({ ask });
  await go(`/appointments/${APPOINTMENT}${query}`);
  expect(await screen.findByText('Corte')).toBeTruthy();
  expect(screen.queryByTestId('c12-offer-optin')).toBeNull();
});

it('no perfil, liga e desliga cada canal na hora; se não salvar, volta', async () => {
  const profile = [{ ...none, channels: ['push', 'email'] }];
  const sent = api({ profile });
  await go('/perfil/notificacoes');
  await screen.findByTestId('c18-offers');
  await press('E-mail de Studio Bela');
  expect(screen.getByRole('button', { name: 'E-mail de Studio Bela', selected: false })).toBeTruthy();
  expect(sent).toEqual([{ business_id: BUSINESS, channels: ['push'], text_version: 'offers-profile-1', device: 'consumer_app' }]);
  api({ profile, save: 503 });
  await press('Push de Studio Bela');
  expect(await screen.findByText('Não foi possível salvar. Tente de novo.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Push de Studio Bela', selected: true })).toBeTruthy();
});

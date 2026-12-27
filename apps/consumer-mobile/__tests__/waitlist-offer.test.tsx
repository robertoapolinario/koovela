import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

/** Spec 014, US2 (REQ-FIL-013 e 014): a vaga ofertada na C17, com a API simulada. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const OFFER = '01950000-0000-7000-8000-0000000000a1';
const APPOINTMENT = '01950000-0000-7000-8000-0000000000b1';
const STARTS = ['2026-11-28T12:00:00.000Z', '2026-11-28T13:30:00.000Z'] as const;
const offer = () => ({
  offer_id: OFFER, state: 'sent', business_name: 'Studio Bela', business_slug: 'studio-bela', branch_name: 'Pinheiros', item_name: 'Corte', timezone: 'America/Sao_Paulo',
  expires_at: new Date(Date.now() + 892_000).toISOString(), price: { amount_cents: 17000, currency: 'BRL' }, deposit: { amount_cents: 5100, currency: 'BRL' },
  options: STARTS.map((start_at, i) => ({ offer_id: `${OFFER.slice(0, -1)}${i + 1}`, start_at, professional_name: 'Júlia Ramos' })),
});
const draft = {
  appointment_id: APPOINTMENT, branch_id: OFFER, item_kind: 'service', item_id: OFFER, state: 'RASCUNHO', service_name: 'Corte', professional: { professional_id: OFFER, display_name: 'Júlia Ramos' },
  start_at: STARTS[1], end_at: STARTS[1], timezone: 'America/Sao_Paulo', allowed_actions: [],
};

function api({ accept = { status: 201, body: { appointment_id: APPOINTMENT, state: 'RASCUNHO', start_at: STARTS[1], hold_expires_at: null } as unknown }, get = { status: 200, body: offer() as unknown }, open = true, over = {} as object } = {}) {
  const sent: { path: string; body: unknown }[] = [];
  let offers = open ? [{ ...offer(), ...over }] : [];
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body ?? {}) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (pathname === '/v1/consumer/waitlist') return res(200, { items: [], offers });
    if (pathname.startsWith('/v1/consumer/offers/')) {
      if ((init?.method ?? 'GET') === 'GET') return res(get.status, get.body);
      sent.push({ path: pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      offers = [];
      return pathname.endsWith('/dismiss') ? res(204, undefined) : res(accept.status, accept.body);
    }
    if (pathname === `/v1/consumer/appointments/${APPOINTMENT}`) return res(200, draft);
    if (pathname === '/v1/flags') return res(200, { version: 'v1', flags: {} });
    return res(200, { items: [], days: [] });
  }) as unknown as typeof fetch;
  return sent;
}
const go = (url: string) => act(async () => void renderRouter('./app', { initialUrl: url }));
const press = (label: string) => act(async () => void fireEvent.press(screen.getByRole('button', { name: label })));

it('escolhe um horário e segue para a revisão da reserva', async () => {
  const sent = api();
  await go(`/waitlist?offer=${OFFER}`);
  expect(await screen.findByText('Abriram 2 vagas para você')).toBeTruthy();
  expect(screen.getByText(/^14:\d\d$/)).toBeTruthy();
  expect(screen.getByText('Este estabelecimento pede sinal de R$ 51,00 para reservar.'.replace('R$ ', 'R$\u00a0'))).toBeTruthy();
  await act(async () => void fireEvent.press(screen.getByRole('radio', { name: 'Sáb, 28 nov · 10:30, com Júlia Ramos' })));
  await press('Reservar agora');
  expect(await screen.findByTestId('screen-C08')).toBeTruthy();
  expect(sent).toEqual([{ path: `/v1/consumer/offers/${OFFER}/accept`, body: { start_at: STARTS[1], channel: 'consumer_app' } }]);
});

it('vaga preenchida por outra pessoa: avisa e continua na fila', async () => {
  api({ accept: { status: 409, body: { code: 'offer.slot_already_filled' } } });
  await go('/waitlist');
  await screen.findByTestId('c17-offer');
  await press('Reservar agora');
  expect(await screen.findByText('A vaga já foi preenchida')).toBeTruthy();
  expect(screen.getByText('Você continua na fila. Avisamos quando abrir outra.')).toBeTruthy();
  expect(screen.queryByTestId('c17-offer')).toBeNull();
});

it('dispensa a vaga', async () => {
  const sent = api();
  await go('/waitlist');
  await screen.findByTestId('c17-offer');
  await press('Dispensar');
  expect(await screen.findByText('Vaga dispensada. Você continua na fila.')).toBeTruthy();
  expect(sent.map((x) => x.path)).toEqual([`/v1/consumer/offers/${OFFER}/dismiss`]);
});

it('aviso aberto depois do prazo explica o que houve', async () => {
  api({ open: false, get: { status: 410, body: { code: 'offer.expired' } } });
  await go(`/waitlist?offer=${OFFER}`);
  expect(await screen.findByText('O prazo da vaga acabou')).toBeTruthy();
});

it('horário ocioso: mostra o desconto e, se a vaga já foi, não diz que a pessoa está numa fila (US4)', async () => {
  api({ over: { price: { amount_cents: 4800, currency: 'BRL' }, deposit: null, discount_bps: 2000 }, accept: { status: 409, body: { code: 'offer.slot_already_filled' } } });
  await go('/waitlist');
  expect(await screen.findByText('Corte · Studio Bela · R$\u00a048,00 (-20%)')).toBeTruthy();
  await press('Reservar agora');
  expect(await screen.findByText('A vaga já foi preenchida')).toBeTruthy();
  expect(screen.queryByText('Você continua na fila. Avisamos quando abrir outra.')).toBeNull();
});

import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { withFlag } from '@koovela/testing/with-flag';

/** Spec 014, US1 (REQ-FIL-001 a 004): C07 e C17 no app, com a API da fila simulada. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const ENTRY = '01950000-0000-7000-8000-0000000000f1';
const entry = {
  entry_id: ENTRY, state: 'active', business_name: 'Studio Bela', business_slug: 'studio-bela', branch_id: BR, branch_name: 'Pinheiros',
  item_kind: 'service', item_id: SV, item_name: 'Corte', professional_id: PRO, professional_name: 'Júlia Ramos',
  period_from: '2026-11-28', period_to: '2026-12-05', day_window: { from: '00:00', to: '11:59' }, position: 2, queued_at: '2026-11-27T12:00:00.000Z',
};
const QUERY = `slug=studio-bela&branch_id=${BR}&item_kind=service&item_id=${SV}`;

interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | null;
  readonly key: string | null;
}
function api({ items = [] as unknown[], join = { status: 201, body: entry as unknown }, listStatus = 200, flags = {} as Record<string, unknown> } = {}): Sent[] {
  const sent: Sent[] = [];
  const queue = [...items];
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body ?? {}) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    const method = init?.method ?? 'GET';
    if (pathname.includes('/waitlist')) {
      if (method === 'GET') return res(listStatus, listStatus === 200 ? { items: [...queue] } : { code: 'x' });
      sent.push({ method, path: pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null, key: new Headers(init?.headers).get('idempotency-key') });
      if (method === 'DELETE') {
        queue.pop();
        return res(204, undefined);
      }
      if (join.status === 201) queue.push(join.body);
      return res(join.status, join.body);
    }
    if (pathname === '/v1/flags') return res(200, { version: 'v1', flags });
    if (pathname === '/v1/public/studio-bela') return res(200, { name: 'Studio Bela', branches: [{ branch_id: BR, name: 'Pinheiros' }] });
    if (pathname.includes('/catalog/items/')) return res(200, { id: SV, kind: 'service', name: 'Corte' });
    if (pathname.endsWith('/availability')) return res(200, { professionals: [{ professional_id: PRO, display_name: 'Júlia Ramos' }], days: [] });
    return res(200, { items: [] });
  }) as unknown as typeof fetch;
  return sent;
}
async function open(url: string): Promise<void> {
  await act(async () => {
    renderRouter('./app', { initialUrl: url });
  });
}
const press = (label: string) => act(async () => void fireEvent.press(screen.getByRole('button', { name: label })));
const type = (label: string, value: string) => act(async () => void fireEvent.changeText(screen.getByLabelText(label), value));

it('entra na fila com profissional, período e parte do dia, e vê a posição', async () => {
  const sent = api();
  await open(`/waitlist?${QUERY}`);
  expect(await screen.findByText('Studio Bela · Pinheiros')).toBeTruthy();
  await press('Júlia Ramos');
  await type('De', '28/11/2026');
  await type('Até', '05/12/2026');
  await press('Manhã');
  await press('Entrar na fila');
  expect(await screen.findByText('2º na fila')).toBeTruthy();
  expect(screen.getByText('28/11 a 05/12 · manhã · com Júlia')).toBeTruthy();
  expect(screen.getByText('Você entrou na fila. Avisamos assim que abrir uma vaga.')).toBeTruthy();
  expect(sent).toEqual([
    {
      method: 'POST',
      path: '/v1/consumer/businesses/studio-bela/waitlist',
      body: { branch_id: BR, item_kind: 'service', item_id: SV, professional_id: PRO, period_from: '2026-11-28', period_to: '2026-12-05', day_window: { from: '00:00', to: '11:59' } },
      key: expect.any(String),
    },
  ]);
});

it('horário específico vira uma faixa de um horário só; data e horário inválidos não são enviados', async () => {
  const sent = api();
  await open(`/waitlist?${QUERY}`);
  await type('De', '31/02/2027');
  await press('Entrar na fila');
  expect(screen.getByText('Informe a data como dia/mês/ano.')).toBeTruthy();
  await type('De', '28/11/2026');
  await press('Horário específico');
  await type('Horário', '25:00');
  await press('Entrar na fila');
  expect(screen.getByText('Informe o horário como 14:30.')).toBeTruthy();
  expect(sent).toEqual([]);
  await type('Horário', '14:30');
  await press('Entrar na fila');
  expect(sent[0]?.body).toMatchObject({ professional_id: null, day_window: { from: '14:30', to: '14:30' } });
});

it('no limite de filas, mostra o motivo e continua no formulário', async () => {
  api({ join: { status: 409, body: { code: 'waitlist.limit_reached', detail: 'Você já está em 3 filas neste estabelecimento.' } } });
  await open(`/waitlist?${QUERY}`);
  await press('Entrar na fila');
  expect(await screen.findByText('Você já está em 3 filas neste estabelecimento.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Entrar na fila' })).toBeTruthy();
});

it('sai da fila pela lista', async () => {
  const sent = api({ items: [entry] });
  await open('/waitlist');
  await screen.findByText('Corte · Studio Bela');
  await press('Sair da fila de Corte em Studio Bela');
  expect(await screen.findByText('Você não está em nenhuma fila de espera.')).toBeTruthy();
  expect(sent).toMatchObject([{ method: 'DELETE', path: `/v1/consumer/waitlist/${ENTRY}` }]);
});

it('sem login, pede para entrar', async () => {
  api({ listStatus: 401 });
  await open('/waitlist');
  expect(await screen.findByText('Entre com o seu celular para ver e entrar em filas de espera.')).toBeTruthy();
});

withFlag('scheduling.waitlist', [true, false], (on, flags) => {
  it(on ? 'a C07 leva à fila com o serviço escolhido' : 'a C07 não mostra a fila', async () => {
    api({ flags });
    await open(`/studio-bela/book?branch_id=${BR}&item_kind=service&item_id=${SV}`);
    await screen.findByTestId('screen-C07');
    if (!on) {
      await act(async () => void (await Promise.resolve()));
      expect(screen.queryByTestId('c07-waitlist')).toBeNull();
      return;
    }
    await act(async () => void fireEvent.press(await screen.findByTestId('c07-waitlist')));
    expect(await screen.findByText('Studio Bela · Pinheiros')).toBeTruthy();
  });
});

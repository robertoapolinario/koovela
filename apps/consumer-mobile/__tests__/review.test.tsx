import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

/** T009 (spec 016, US1): C16 no app, com a API de avaliações simulada. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const APPT = '01950000-0000-7000-8000-000000000095';
const TAGS = ['result', 'punctuality', 'service', 'ambience', 'hygiene', 'fair_price'];
const appt = {
  appointment_id: APPT,
  state: 'CONCLUIDO',
  business: { name: 'Studio Bela', slug: 'studio-bela' },
  branch: { name: 'Pinheiros', address_full: null, neighborhood: 'Pinheiros' },
  service_name: 'Corte + Escova',
  professional: { professional_id: APPT, display_name: 'Júlia Ramos' },
  start_at: '2026-11-28T13:00:00.000Z',
  end_at: '2026-11-28T14:30:00.000Z',
  timezone: 'America/Sao_Paulo',
  price: { amount_cents: 8000, currency: 'BRL' },
  allowed_actions: [],
};
const fresh = { can_review: true, can_edit: false, blocked_reason: null, closes_at: '2026-12-12T14:30:00.000Z', visibility: 'public', available_tags: TAGS, author_preview: 'Ana S.', review: null };
const mine = { review_id: APPT, rating: 3, tags: ['service'], comment: 'Bom', show_first_name: true, author_display: 'Ana S.', state: 'scheduled', publish_at: null, editable_until: '2026-12-12T14:30:00.000Z', edited: false };

interface Sent {
  readonly method: string;
  readonly body: Record<string, unknown> | null;
  readonly key: string | null;
}
function api(review: { status: number; body: unknown }, write: { status: number; body?: unknown } = { status: 201, body: mine }): Sent[] {
  const sent: Sent[] = [];
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body ?? {}) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    const method = init?.method ?? 'GET';
    if (pathname.endsWith('/review')) {
      if (method === 'GET') return res(review.status, review.body);
      sent.push({ method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null, key: new Headers(init?.headers).get('idempotency-key') });
      return res(write.status, write.body);
    }
    if (pathname === `/v1/consumer/appointments/${APPT}`) return res(200, appt);
    if (pathname === '/v1/consumer/inbox') {
      return { ...res(200, { items: [{ inbox_item_id: APPT, type_code: 'review_request', title: 'Como foi o atendimento?', body: 'Conte.', manage_url: `https://app.koovela.com/avaliar/${APPT}`, created_at: appt.end_at, read_at: null }] }), ok: true } as Response;
    }
    return res(200, { items: [], flags: {} });
  }) as unknown as typeof fetch;
  return sent;
}
async function open(url: string): Promise<void> {
  await act(async () => {
    renderRouter('./app', { initialUrl: url });
  });
}
const press = (label: string, role: 'button' | 'radio' = 'button') => act(async () => void fireEvent.press(screen.getByRole(role, { name: label })));

it('da central de avisos ao envio: nota, destaques, comentário e nome', async () => {
  const sent = api({ status: 200, body: fresh });
  await open('/avisos');
  await screen.findByRole('button', { name: 'Avaliar atendimento' });
  await press('Avaliar atendimento');
  expect(await screen.findByText('Como foi com Júlia?')).toBeTruthy();
  expect(screen.getByText('Corte + Escova · sábado, 28 nov')).toBeTruthy();
  expect(screen.getByText(/aparece na página do estabelecimento Studio Bela como “Ana S.”/)).toBeTruthy();
  expect(screen.getByText(/Não inclua dados pessoais nem de saúde/)).toBeTruthy();

  // Sem nota não há envio.
  await press('Enviar avaliação');
  expect(sent).toEqual([]);

  await press('4 estrelas', 'radio');
  expect(screen.getByText('Muito bom!')).toBeTruthy();
  await press('Resultado');
  await press('Pontualidade');
  await press('Pontualidade');
  await act(async () => void fireEvent.changeText(screen.getByLabelText('Comentário (opcional)'), ' Amei o corte! '));
  await act(async () => void fireEvent(screen.getByRole('switch', { name: 'Mostrar meu primeiro nome' }), 'valueChange', false));
  expect(screen.getByText(/como “cliente Koovela”/)).toBeTruthy();
  await press('Enviar avaliação');
  expect(await screen.findByText('Avaliação enviada. Obrigado!')).toBeTruthy();
  expect(sent).toEqual([{ method: 'POST', body: { rating: 4, tags: ['result'], comment: 'Amei o corte!', show_first_name: false }, key: expect.stringContaining(APPT) }]);
});

it('em saúde, diz que só a equipe vê e não oferece "Preço justo"', async () => {
  api({ status: 200, body: { ...fresh, visibility: 'private', available_tags: TAGS.slice(0, 5) } });
  await open(`/review/${APPT}`);
  expect(await screen.findByText(/Só a equipe do estabelecimento Studio Bela vê/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Higiene' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Preço justo' })).toBeNull();
});

it('quem já avaliou abre preenchido, edita, e remove só depois de confirmar', async () => {
  const sent = api({ status: 200, body: { ...fresh, can_review: false, can_edit: true, blocked_reason: 'review.already_reviewed', review: mine } }, { status: 200, body: mine });
  await open(`/review/${APPT}`);
  expect((await screen.findByRole('radio', { name: '3 estrelas' })).props.accessibilityState.checked).toBe(true);
  await press('5 estrelas', 'radio');
  await press('Salvar alterações');
  expect(await screen.findByText('Alterações salvas.')).toBeTruthy();

  await open(`/review/${APPT}`);
  await screen.findByText('Como foi com Júlia?');
  await press('Remover avaliação');
  expect(screen.getByText(/não poderá ser avaliado de novo/)).toBeTruthy();
  expect(sent.map((x) => x.method)).toEqual(['PATCH']);
  await press('Sim, remover');
  expect(await screen.findByText('Avaliação removida.')).toBeTruthy();
  expect(sent.map((x) => [x.method, x.body?.rating])).toEqual([['PATCH', 5], ['DELETE', undefined]]);
});

it('quem avaliou lê a resposta do estabelecimento na própria avaliação (US3)', async () => {
  api({ status: 200, body: { ...fresh, can_review: false, blocked_reason: 'review.already_reviewed', visibility: 'private', review: mine, reply: { body: 'Obrigada pela visita!' } } });
  await open(`/review/${APPT}`);
  expect(await screen.findByText('Resposta do estabelecimento')).toBeTruthy();
  expect(screen.getByText('Obrigada pela visita!')).toBeTruthy();
});

it('quem é da equipe do estabelecimento lê o motivo, sem formulário (US5)', async () => {
  api({ status: 200, body: { ...fresh, can_review: false, blocked_reason: 'review.staff_member' } });
  await open(`/review/${APPT}`);
  expect(await screen.findByText('Quem trabalha no estabelecimento não pode avaliar os atendimentos dele.')).toBeTruthy();
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
});

it('mostra a recusa da API e mantém o que foi escrito', async () => {
  api({ status: 200, body: fresh }, { status: 409, body: { code: 'review.window_closed', detail: 'O prazo acabou.' } });
  await open(`/review/${APPT}`);
  await screen.findByText('Como foi com Júlia?');
  await press('2 estrelas', 'radio');
  await press('Enviar avaliação');
  expect(await screen.findByText('O prazo acabou.')).toBeTruthy();
  expect(screen.getByRole('radio', { name: '2 estrelas' }).props.accessibilityState.checked).toBe(true);
});

it.each([
  ['ligada', 200, true],
  ['desligada', 404, false],
])('com a função %s, o atendimento concluído oferece a avaliação só quando ela existe', async (_name, status, visible) => {
  api({ status, body: status === 200 ? fresh : { code: 'platform.not_found' } });
  await open(`/appointments/${APPT}`);
  await screen.findByText(/Corte \+ Escova/);
  // O teste do expo-router usa relógio simulado: avança para a consulta da avaliação terminar.
  await act(async () => void (await jest.advanceTimersByTimeAsync(50)));
  expect(Boolean(screen.queryByText('Avaliar atendimento'))).toBe(visible);
});

import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

/** T027 e T029 (spec 016, US4): na C16, o autor sabe por que a avaliação foi retida ou removida. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const APPT = '01950000-0000-7000-8000-000000000095';
const appt = {
  appointment_id: APPT, state: 'CONCLUIDO', business: { name: 'Studio Bela', slug: 'studio-bela' }, branch: { name: 'Pinheiros', address_full: null, neighborhood: null }, service_name: 'Corte',
  professional: { professional_id: APPT, display_name: 'Júlia Ramos' }, start_at: '2026-11-28T13:00:00.000Z', end_at: '2026-11-28T14:30:00.000Z', timezone: 'America/Sao_Paulo', price: { amount_cents: 8000, currency: 'BRL' }, allowed_actions: [],
};
const mine = { review_id: APPT, rating: 2, tags: [], comment: 'Liguem 11 98765-4321', show_first_name: true, author_display: 'Ana S.', state: 'held', publish_at: null, editable_until: '2026-12-12T14:30:00.000Z', edited: false };
const context = { can_review: false, can_edit: true, blocked_reason: 'review.already_reviewed', closes_at: '2026-12-12T14:30:00.000Z', visibility: 'public', available_tags: ['result'], author_preview: 'Ana S.', review: mine };

async function open(first: object, afterWrite: object = first): Promise<void> {
  let current = first;
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (pathname === `/v1/consumer/appointments/${APPT}`) return res(200, appt);
    if (!pathname.endsWith('/review')) return res(200, { items: [], flags: {} });
    if ((init?.method ?? 'GET') === 'GET') return res(200, current);
    current = afterWrite;
    return res(201, mine);
  }) as unknown as typeof fetch;
  await act(async () => {
    renderRouter('./app', { initialUrl: `/review/${APPT}` });
  });
}

it('retida no envio: a tela continua aberta, com o motivo e o caminho para corrigir', async () => {
  await open({ ...context, can_review: true, can_edit: false, blocked_reason: null, review: null }, { ...context, moderation: { status: 'held', reason: 'health_terms' } });
  await act(async () => void fireEvent.press(await screen.findByRole('radio', { name: '2 estrelas' })));
  await act(async () => void fireEvent.press(screen.getByRole('button', { name: 'Enviar avaliação' })));
  expect(await screen.findByText('Sua avaliação está em análise')).toBeTruthy();
  expect(screen.getByText('O texto parece ter dados de saúde. Você pode corrigir o texto agora ou esperar a decisão.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Salvar alterações' })).toBeTruthy();
});

it('removida pela moderação: mostra o motivo escrito; sem prazo para corrigir, só informa', async () => {
  await open({ ...context, can_edit: false, review: { ...mine, state: 'removed' }, moderation: { status: 'removed', note: 'Tem um telefone.' } });
  expect(await screen.findByText('Sua avaliação foi removida')).toBeTruthy();
  expect(screen.getByText('Motivo: Tem um telefone.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Salvar alterações' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remover avaliação' })).toBeNull();
});

import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';

/** T020 (spec 016, US2): C04 e C06 com as avaliações públicas, com a API simulada. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const PRO = '01950000-0000-7000-8000-000000000092';
const NEW_PRO = '01950000-0000-7000-8000-000000000093';
const ITEM = '0190f0a1-0000-7000-8000-0000000000e1';
const business = { status: 'published', name: 'Studio Bela', description: '', vertical: { category: 'Salão de beleza' }, price_display: 'public', health_deposit: null, branches: [{ branch_id: 'b1', slug: null, name: 'Pinheiros', address_display: 'R. dos Pinheiros, 870', opening_hours_summary: [] }] };
const pro = (professional_id: string, display_name: string) => ({ professional_id, display_name, photo_url: null, bio: null, specialties: ['Cabelo'], branch_ids: ['b1'], council: null, registration_number: null, registration_uf: null });
const review = (n: number, over = {}) => ({ review_id: `r${n}`, rating: 5, tags: [], comment: `Comentário ${n}`, author_display: 'Ana S.', service_month: '2026-11', item_id: ITEM, professional_id: PRO, ...over });
const rated = { visible: true, business: { average: 4.9, count_12m: 127 }, branches: [], professionals: [{ professional_id: PRO, average: 4.9, count_12m: 86 }, { professional_id: NEW_PRO, average: null, count_12m: 2 }] };

interface Answers {
  readonly ratings: { status: number; body: unknown };
  /** Uma página por cursor; a primeira tem a chave vazia. */
  readonly reviews?: Record<string, unknown>;
}
function api({ ratings, reviews = {} }: Answers): void {
  const res = (status: number, body: unknown) => ({ status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
  global.fetch = jest.fn(async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname === '/v1/public/studio-bela') return res(200, business);
    if (u.pathname.endsWith('/ratings')) return res(ratings.status, ratings.body);
    if (u.pathname.endsWith('/reviews')) return res(200, reviews[u.searchParams.get('cursor') ?? '']);
    if (u.pathname.endsWith('/catalog')) return res(200, { price_display: 'public', groups: [{ name: 'Cabelos', items: [{ kind: 'service', id: ITEM, name: 'Corte + Escova', duration_min: 45, photos: [] }] }] });
    if (u.pathname.endsWith('/professionals')) return res(200, { items: [pro(PRO, 'Júlia Ramos'), pro(NEW_PRO, 'Bia Nova')] });
    return res(200, { items: [], flags: {} });
  }) as unknown as typeof fetch;
}
async function open(url: string): Promise<void> {
  await act(async () => {
    renderRouter('./app', { initialUrl: url });
  });
  await act(async () => jest.advanceTimersByTimeAsync(50));
}
const press = async (role: 'button' | 'tab', name: string) => {
  await act(async () => void fireEvent.press(screen.getByRole(role, { name })));
  await act(async () => jest.advanceTimersByTimeAsync(50));
};

it('C04 mostra a nota e leva à aba Avaliações, com autor, serviço, profissional e mês', async () => {
  api({ ratings: { status: 200, body: rated }, reviews: { '': { summary: rated.business, items: [review(1), review(2, { professional_id: null, author_display: 'cliente Koovela', rating: 4 })], next_cursor: null } } });
  await open('/studio-bela');
  expect(screen.getByLabelText('Nota 4,9 de 5, com 127 avaliações')).toBeTruthy();
  await press('tab', 'Avaliações');
  expect(screen.getByTestId('screen-C04-reviews')).toBeTruthy();
  expect(screen.getByText('127 avaliações nos últimos 12 meses, só de atendimentos concluídos')).toBeTruthy();
  const [first, second] = screen.getAllByTestId('public-review');
  expect(within(first!).getByText('Corte + Escova · com Júlia Ramos · nov 2026')).toBeTruthy();
  expect(within(first!).getByLabelText('Nota 5 de 5')).toBeTruthy();
  expect(within(second!).getByText('Corte + Escova · nov 2026')).toBeTruthy();
  expect(within(second!).getByText('cliente Koovela')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Ver mais avaliações' })).toBeNull();
});

it('com menos de 5 avaliações não há nota, e os comentários aparecem', async () => {
  const few = { average: null, count_12m: 4 };
  api({ ratings: { status: 200, body: { ...rated, business: few, professionals: [] } }, reviews: { '': { summary: few, items: [review(1)], next_cursor: null } } });
  await open('/studio-bela/reviews');
  expect(screen.getByText('Poucas avaliações ainda')).toBeTruthy();
  expect(screen.getByText('A nota aparece quando houver pelo menos 5 avaliações.')).toBeTruthy();
  expect(screen.queryByTestId('rating')).toBeNull();
  expect(screen.getAllByTestId('public-review')).toHaveLength(1);
});

it('"Ver mais avaliações" acrescenta a página seguinte', async () => {
  api({ ratings: { status: 200, body: rated }, reviews: { '': { summary: rated.business, items: [review(1)], next_cursor: 'c2' }, c2: { summary: rated.business, items: [review(2)], next_cursor: null } } });
  await open('/studio-bela/reviews');
  await press('button', 'Ver mais avaliações');
  expect(screen.getByText('Comentário 1')).toBeTruthy();
  expect(screen.getByText('Comentário 2')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Ver mais avaliações' })).toBeNull();
});

it('mostra a resposta do estabelecimento, e "editada" só na que mudou depois dela (US3)', async () => {
  const reply = { body: 'Obrigada pela visita!' };
  api({ ratings: { status: 200, body: rated }, reviews: { '': { summary: rated.business, items: [review(1, { reply, edited: true }), review(2, { reply, edited: false }), review(3)], next_cursor: null } } });
  await open('/studio-bela/reviews');
  const [edited, untouched, silent] = screen.getAllByTestId('public-review');
  expect(within(edited!).getByText('Resposta do estabelecimento')).toBeTruthy();
  expect(within(edited!).getByText('Obrigada pela visita!')).toBeTruthy();
  expect(within(edited!).getByText(/editada$/)).toBeTruthy();
  expect(within(untouched!).getByText('Obrigada pela visita!')).toBeTruthy();
  expect(within(untouched!).queryByText(/editada/)).toBeNull();
  expect(within(silent!).queryByTestId('review-reply')).toBeNull();
});

it('C06 mostra a nota só de quem já tem 5 avaliações', async () => {
  api({ ratings: { status: 200, body: rated } });
  await open('/studio-bela/professionals');
  const [julia, bia] = screen.getAllByTestId('c06-professional-card');
  expect(within(julia!).getByLabelText('Nota 4,9 de 5, com 86 avaliações')).toBeTruthy();
  expect(within(bia!).queryByTestId('rating')).toBeNull();
});

it.each([
  ['a função está desligada', { status: 404, body: { status: 404 } }],
  ['o estabelecimento não mostra avaliações', { status: 200, body: { visible: false, business: { average: null, count_12m: 0 }, branches: [], professionals: [] } }],
])('C04 fica como antes quando %s', async (_name, ratings) => {
  api({ ratings });
  await open('/studio-bela');
  expect(screen.getByTestId('screen-C04')).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Avaliações' })).toBeNull();
  expect(screen.queryByText('Poucas avaliações')).toBeNull();
});

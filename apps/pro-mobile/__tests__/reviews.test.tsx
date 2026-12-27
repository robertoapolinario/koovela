import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import * as flags from '@koovela/platform-flags/react';
import * as names from '@koovela/sdk/names';
import * as reviewsSdk from '@koovela/sdk/reviews';
import * as workforceSdk from '@koovela/sdk/workforce';
import ProfileScreen from '../app/(tabs)/profile.tsx';
import OwnReviewsScreen from '../app/profile/reviews.tsx';

/** T025 (spec 016, US3): K05 › Minhas avaliações, com a API simulada (Figma 204:9623). */
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});
jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }, Redirect: ({ href }: { href: string }) => <Text>{`redirect ${href}`}</Text> };
});

const PRO = '01950000-0000-7000-8000-000000000021';
const review = (n: number, over = {}) => ({
  review_id: `r${n}`, rating: 4, tags: [], comment: `Comentário ${n}`, author_display: 'Ana S.', created_at: '2026-11-28T18:00:00.000Z', state: 'published', publish_at: null, edited: false,
  branch_id: 'b1', item_id: 'i1', professional_id: PRO, reply: null, can_reply: true, ...over,
});
const ok = (data: unknown) => ({ status: 200, headers: new Headers(), data }) as never;
const page = (items: unknown[], over = {}) => ok({ summary: { average: 4.9, count_12m: 86, distribution: [] }, professionals: [], unanswered_count: 1, items, next_cursor: null, ...over });
const press = (name: string) => act(async () => void fireEvent.press(screen.getByRole('button', { name })));

let list: jest.SpyInstance;
let reviewsOn: boolean;
beforeEach(() => {
  reviewsOn = true;
  jest.spyOn(flags, 'useFlag').mockImplementation((key) => key === 'engagement.reviews' && reviewsOn);
  jest.spyOn(names, 'loadItemNames').mockResolvedValue({ i1: 'Corte + Escova' });
  jest.spyOn(workforceSdk, 'getMyProProfile').mockResolvedValue(ok({ professional_id: PRO, display_name: 'Júlia Ramos', specialties: [], branch_ids: [] }));
  list = jest.spyOn(reviewsSdk, 'listTenantReviews').mockResolvedValue(page([review(1)]));
});
afterEach(() => jest.restoreAllMocks());

it('mostra só as próprias, com nota, serviço e data, e responde', async () => {
  const send = jest.spyOn(reviewsSdk, 'replyToReview').mockResolvedValue(ok({ body: 'Obrigada!', author_role: 'professional', created_at: '2026-12-01T12:00:00.000Z', editable_until: '2026-12-02T12:00:00.000Z' }));
  await render(<OwnReviewsScreen />);
  const card = await screen.findByTestId('own-review');
  expect(screen.getByText('4,9 · 86 avaliações nos últimos 12 meses')).toBeTruthy();
  expect(await within(card).findByText('Corte + Escova · 28 nov')).toBeTruthy();
  expect(within(card).getByLabelText('Nota 4 de 5')).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ professional_id: PRO });

  await press('Responder');
  expect(send).not.toHaveBeenCalled();
  await act(async () => void fireEvent.changeText(screen.getByLabelText('Resposta à avaliação de Ana S.'), ' Obrigada! '));
  await press('Responder');
  expect(send).toHaveBeenCalledWith('r1', { body: 'Obrigada!' });
  expect(within(await screen.findByTestId('own-reply')).getByText(/Você pode editar até 2 dez/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sem resposta (0)' })).toBeTruthy();
});

it('"Sem resposta" filtra, e a falha avisa e deixa tentar de novo', async () => {
  await render(<OwnReviewsScreen />);
  await screen.findByTestId('own-review');
  list.mockResolvedValue({ status: 500 });
  await press('Sem resposta (1)');
  expect(await screen.findByText('Não foi possível carregar as avaliações. Tente de novo.')).toBeTruthy();
  list.mockResolvedValue(page([review(2)]));
  await press('Tentar de novo');
  expect(await screen.findByText('Comentário 2')).toBeTruthy();
  expect(list).toHaveBeenLastCalledWith({ professional_id: PRO, unanswered: true });
});

it('a recusa mantém o que foi escrito', async () => {
  jest.spyOn(reviewsSdk, 'replyToReview').mockResolvedValue({ status: 409 } as never);
  await render(<OwnReviewsScreen />);
  await screen.findByTestId('own-review');
  await act(async () => void fireEvent.changeText(screen.getByLabelText(/Resposta à avaliação/), 'Volte sempre'));
  await press('Responder');
  expect(await screen.findByText('Não foi possível salvar a resposta. Tente de novo.')).toBeTruthy();
  expect(screen.getByDisplayValue('Volte sempre')).toBeTruthy();
});

it('o caminho no perfil e a tela só existem com a função ligada', async () => {
  const shown = await render(<ProfileScreen />);
  expect(await screen.findByTestId('row-pro-reviews')).toBeTruthy();
  await shown.unmount();
  reviewsOn = false;
  await render(<ProfileScreen />);
  await screen.findByText('Júlia Ramos');
  expect(screen.queryByTestId('row-pro-reviews')).toBeNull();
  await render(<OwnReviewsScreen />);
  expect(await screen.findByText('redirect /profile')).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
});

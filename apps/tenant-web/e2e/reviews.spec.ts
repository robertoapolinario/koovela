import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T025 (spec 016, US3): P24 e a lista da KD5, com filtros, resposta e a opção de esconder (Figma 202:16956 e 204:9623). API simulada. */
const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000021';
const ITEM = '01950000-0000-7000-8000-000000000031';

const review = (n: number, over = {}) => ({
  review_id: `01950000-0000-7000-8000-00000000009${n}`,
  rating: 5,
  tags: [],
  comment: `Comentário ${n}`,
  author_display: 'Ana S.',
  created_at: '2026-11-28T18:00:00.000Z',
  state: 'published',
  publish_at: null,
  edited: false,
  branch_id: BR,
  item_id: ITEM,
  professional_id: PRO,
  reply: null as unknown,
  can_reply: true,
  ...over,
});
type Review = ReturnType<typeof review>;

interface Options {
  readonly flag?: boolean;
  /** A configuração da página: o que a API devolve, ou a recusa a quem não é Proprietário. */
  readonly settings?: { readonly show_reviews_on_page: boolean; readonly always_private: boolean } | 'forbidden';
  readonly reviews?: Review[];
  readonly average?: number | null;
}

/** API simulada que guarda a resposta e a opção, como a de verdade. */
async function api(page: Page, { flag = true, settings = 'forbidden', reviews = [review(1), review(2, { rating: 2, tags: ['hygiene'] })], average = 4.9 }: Options = {}) {
  const calls = { lists: [] as URLSearchParams[], replies: [] as unknown[], settings: [] as unknown[], failReply: false };
  let items = reviews;
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    const reply = /^PUT \/v1\/tenant\/reviews\/([0-9a-f-]+)\/reply$/.exec(key);
    if (reply) {
      calls.replies.push(req.postDataJSON());
      if (calls.failReply) return route.fulfill({ status: 409, json: { code: 'review.reply_locked', detail: 'O prazo para editar a resposta acabou.' } });
      const body = { body: (req.postDataJSON() as { body: string }).body, author_role: 'owner', created_at: '2026-12-01T12:00:00.000Z', editable_until: '2026-12-02T12:00:00.000Z' };
      items = items.map((r) => (r.review_id === reply[1] ? { ...r, reply: body } : r));
      return route.fulfill({ json: body });
    }
    switch (key) {
      case 'GET /v1/flags':
        return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.reviews': flag } } });
      case 'GET /v1/tenant/businesses':
        return route.fulfill({ json: { items: [{ business_id: B, name: 'Salão Ágata', slug: 'salao-agata', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
      case 'GET /v1/tenant/branches':
        return route.fulfill({ json: { items: [{ branch_id: BR, business_id: B, name: 'Unidade Centro', slug: 'centro', state: 'active', timezone: 'America/Sao_Paulo' }] } });
      case 'GET /v1/tenant/professionals':
        return route.fulfill({ json: { items: [{ professional_id: PRO, display_name: 'Júlia Ramos' }], next_cursor: null } });
      case 'GET /v1/tenant/catalog/services':
        return route.fulfill({ json: { items: [{ service_id: ITEM, name: 'Corte + Escova' }], next_cursor: null } });
      case 'GET /v1/pro/profile':
        return route.fulfill({ json: { professional_id: PRO, display_name: 'Júlia Ramos', specialties: [], branch_ids: [BR] } });
      case 'GET /v1/tenant/reviews/settings':
        return settings === 'forbidden' ? route.fulfill({ status: 403, json: { code: 'platform.forbidden' } }) : route.fulfill({ json: { items: [{ business_id: B, ...settings }] } });
      case 'PUT /v1/tenant/reviews/settings':
        calls.settings.push(req.postDataJSON());
        return route.fulfill({ json: { ...(req.postDataJSON() as object), always_private: false } });
      case 'GET /v1/tenant/reviews': {
        calls.lists.push(url.searchParams);
        const shown = items.filter((r) => (url.searchParams.get('unanswered') !== 'true' || !r.reply) && r.rating <= Number(url.searchParams.get('rating_lte') ?? 5));
        return route.fulfill({
          json: {
            summary: { average, count_12m: 86, distribution: [5, 4, 3, 2, 1].map((rating) => ({ rating, count: rating === 5 ? 80 : 1 })) },
            professionals: [{ professional_id: PRO, average, count_12m: 86 }],
            unanswered_count: items.filter((r) => !r.reply).length,
            items: shown,
            next_cursor: null,
          },
        });
      }
      default:
        return route.fulfill({ json: { items: [], next_cursor: null } });
    }
  });
  return calls;
}
const cards = (page: Page) => page.getByTestId('team-review');

test('P24 mostra nota, distribuição, nota por profissional e cada avaliação, com axe AA', async ({ page }) => {
  await api(page, { settings: { show_reviews_on_page: true, always_private: false } });
  await page.goto('/reviews');
  await expect(page.getByTestId('team-summary')).toContainText('4,9');
  await expect(page.getByTestId('team-summary').getByRole('progressbar')).toHaveCount(5);
  await expect(page.getByTestId('team-professionals')).toContainText('★ 4,9 · 86');
  await expect(cards(page).first()).toContainText('Júlia Ramos · Corte + Escova · 28 nov');
  await expect(cards(page).nth(1).getByRole('img', { name: 'Nota 2 de 5' })).toBeVisible();
  await expect(cards(page).nth(1)).toContainText('Higiene');
  // REQ-AVA-022: a avaliação em si não tem edição nem remoção para o estabelecimento.
  await expect(cards(page).first().getByRole('button')).toHaveText(['Responder']);
  await expectNoA11yViolations(page);
});

test('P24 filtra por filial, profissional, período, sem resposta e nota baixa', async ({ page }) => {
  const calls = await api(page);
  await page.goto('/reviews');
  await expect(cards(page)).toHaveCount(2);
  await page.getByRole('button', { name: '≤ 3 estrelas' }).click();
  await expect(cards(page)).toHaveCount(1);
  expect(calls.lists.at(-1)?.get('rating_lte')).toBe('3');
  await page.getByRole('button', { name: 'Sem resposta (2)' }).click();
  await expect(cards(page)).toHaveCount(2);
  expect(calls.lists.at(-1)?.get('unanswered')).toBe('true');
  expect(calls.lists.at(-1)?.get('rating_lte')).toBeNull();
  const filters = page.getByTestId('review-filters');
  await filters.getByLabel('Filial').selectOption(BR);
  await filters.getByLabel('Profissional').selectOption({ label: 'Júlia Ramos' });
  await filters.getByLabel('Período').selectOption('30');
  await expect.poll(() => calls.lists.at(-1)?.get('from')).toBeTruthy();
  expect(calls.lists.at(-1)?.get('branch_id')).toBe(BR);
  expect(calls.lists.at(-1)?.get('professional_id')).toBe(PRO);
  const days = (Date.now() - Date.parse(calls.lists.at(-1)?.get('from') ?? '')) / 86_400_000;
  expect(days).toBeGreaterThan(29.9);
  expect(days).toBeLessThan(30.1);
});

test('P24: responde, corrige a resposta e vê a recusa depois do prazo', async ({ page }) => {
  const calls = await api(page, { reviews: [review(1)] });
  await page.goto('/reviews');
  const card = cards(page).first();
  await expect(card).toContainText('A resposta é pública');
  await expect(card.getByRole('button', { name: 'Responder' })).toBeDisabled();
  await card.getByLabel('Resposta à avaliação de Ana S.').fill(' Obrigada! ');
  await card.getByRole('button', { name: 'Responder' }).click();
  await expect(card.getByTestId('team-reply')).toContainText('Obrigada!');
  await expect(card).toContainText(/Você pode editar até 2 dez/);
  await expect(page.getByRole('button', { name: 'Sem resposta (0)' })).toBeVisible();
  await expectNoA11yViolations(page);

  calls.failReply = true;
  await card.getByRole('button', { name: 'Editar resposta' }).click();
  await card.getByRole('textbox').fill('Obrigada, Ana!');
  await card.getByRole('button', { name: 'Salvar resposta' }).click();
  await expect(card.getByRole('alert')).toContainText('O prazo para editar a resposta acabou.');
  await expect(card.getByRole('textbox')).toHaveValue('Obrigada, Ana!');
  expect(calls.replies).toEqual([{ body: 'Obrigada!' }, { body: 'Obrigada, Ana!' }]);
});

test('P24: só o Proprietário vê a opção de esconder; em saúde ela vem travada', async ({ page }) => {
  const calls = await api(page, { settings: { show_reviews_on_page: true, always_private: false } });
  await page.goto('/reviews');
  const show = page.getByRole('switch', { name: 'Mostrar avaliações na página' });
  await expect(show).toBeChecked();
  await show.click();
  await expect(show).not.toBeChecked();
  expect(calls.settings).toEqual([{ business_id: B, show_reviews_on_page: false }]);

  await page.unrouteAll();
  await api(page, { settings: { show_reviews_on_page: false, always_private: true }, reviews: [review(1, { state: 'private' })] });
  await page.reload();
  await expect(show).toBeDisabled();
  await expect(page.getByTestId('review-visibility')).toContainText('sempre privadas');
  await expect(cards(page).first()).toContainText('Só a equipe vê esta avaliação');
  await expect(cards(page).first()).toContainText('Só o cliente vê a resposta');

  await page.unrouteAll();
  await api(page);
  await page.reload();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.getByTestId('review-visibility')).toHaveCount(0);
});

test('P24 sem nota com menos de 5 avaliações; quem não pode responder só lê', async ({ page }) => {
  await api(page, { average: null, reviews: [review(1, { can_reply: false })] });
  await page.goto('/reviews');
  await expect(page.getByTestId('team-summary')).toContainText('Poucas avaliações ainda');
  await expect(cards(page).first()).toContainText('Comentário 1');
  await expect(cards(page).getByRole('textbox')).toHaveCount(0);
});

test('KD5: do perfil às próprias avaliações, sem resposta, e responde, com axe AA', async ({ page }) => {
  const calls = await api(page, { reviews: [review(1)] });
  await page.goto('/pro/profile');
  await page.getByRole('link', { name: 'Minhas avaliações' }).click();
  await expect(page.locator('[data-screen-code="KD5-reviews"]')).toContainText('4,9 · 86 avaliações nos últimos 12 meses');
  await expect(cards(page).first()).toContainText('Corte + Escova · 28 nov');
  expect(calls.lists.at(-1)?.get('professional_id')).toBe(PRO);
  await page.getByRole('button', { name: 'Sem resposta (1)' }).click();
  await expect.poll(() => calls.lists.at(-1)?.get('unanswered')).toBe('true');
  await cards(page).getByRole('textbox').fill('Volte sempre!');
  await cards(page).getByRole('button', { name: 'Responder' }).click();
  await expect(cards(page).getByTestId('team-reply')).toContainText('Volte sempre!');
  expect(calls.replies).toEqual([{ body: 'Volte sempre!' }]);
  await expectNoA11yViolations(page);
});

test('com a função desligada, P24 e KD5 não mostram avaliações nem o caminho até elas', async ({ page }) => {
  const calls = await api(page, { flag: false });
  await page.goto('/reviews');
  await expect(page.locator('[data-screen-code="P24"]')).toBeVisible();
  await page.goto('/pro/profile');
  await expect(page.getByText('Júlia Ramos')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Minhas avaliações' })).toHaveCount(0);
  await page.goto('/pro/profile/reviews');
  await expect(page.locator('[data-screen-code="KD5-reviews"]')).toBeVisible();
  expect(calls.lists).toEqual([]);
});

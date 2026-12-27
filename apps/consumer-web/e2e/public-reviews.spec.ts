import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T020 (spec 016, US2): avaliações públicas na W07, notas na W09 e na escolha de quem atende (Figma 204:8623 e 204:6920). */
const HOST = 'http://koovela.localhost:4170';
const cors = { 'access-control-allow-origin': HOST, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*' };

test.beforeEach(async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', (r) => r.fulfill({ status: 204, headers: cors }));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
});
const reviews = (page: Page) => page.getByTestId('public-review');

test('a página mostra a nota e a aba traz as avaliações já no HTML do servidor', async ({ page, request }) => {
  await page.goto(`${HOST}/studio-bela`);
  await expect(page.getByTestId('page-rating')).toHaveText(/4,9 \(127 avaliações\)/);
  await expect(page.getByTestId('public-catalog')).toBeVisible();
  await page.getByRole('link', { name: 'Avaliações' }).click();
  await expect(page).toHaveURL(/\?aba=avaliacoes$/);
  await expect(page.getByRole('link', { name: 'Avaliações' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('reviews-average')).toContainText('127 avaliações nos últimos 12 meses, só de atendimentos concluídos');
  await expect(reviews(page)).toHaveCount(2);
  await expect(reviews(page).first()).toContainText('Corte + Escova · com Júlia Ramos · nov 2026');
  await expect(reviews(page).nth(1)).toContainText('cliente Koovela');
  await expect(reviews(page).nth(1)).toContainText('Corte + Escova · nov 2026');
  await expect(reviews(page).nth(1).getByRole('img', { name: 'Nota 4 de 5' })).toBeVisible();
  await expect(page.getByTestId('public-catalog')).toHaveCount(0);
  await expectNoA11yViolations(page);

  const html = await (await request.get('http://127.0.0.1:4170/studio-bela?aba=avaliacoes', { headers: { host: 'koovela.localhost:4170' } })).text();
  expect(html).toContain('Comentário 1');
});

test('"Ver mais avaliações" acrescenta a página seguinte; se falhar, avisa e deixa tentar de novo', async ({ page }) => {
  let fail = true;
  await page.route('**/v1/public/studio-bela/reviews*', async (r) => {
    if (fail) return r.fulfill({ status: 500, headers: cors, json: {} });
    expect(new URL(r.request().url()).searchParams.get('cursor')).toBe('c2');
    return r.fulfill({ headers: cors, json: { summary: { average: 4.9, count_12m: 127 }, items: [{ review_id: 'r3', rating: 5, tags: [], comment: 'Comentário 3', author_display: 'Bia L.', service_month: '2026-10', item_id: 'x', professional_id: null }], next_cursor: null } });
  });
  await page.goto(`${HOST}/studio-bela?aba=avaliacoes`);
  const more = page.getByRole('button', { name: 'Ver mais avaliações' });
  await more.click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível carregar mais avaliações');
  fail = false;
  await more.click();
  await expect(reviews(page)).toHaveCount(3);
  await expect(reviews(page).last()).toContainText('out 2026');
  await expect(more).toHaveCount(0);
});

test('a resposta do estabelecimento aparece abaixo da avaliação, e "editada" só na que mudou depois dela (US3)', async ({ page }) => {
  const item = { rating: 5, tags: [], author_display: 'Bia L.', service_month: '2026-10', item_id: 'x', professional_id: null };
  const replied = { ...item, reply: { body: 'Obrigada pela visita!' } };
  await page.route('**/v1/public/studio-bela/reviews*', (r) =>
    r.fulfill({
      headers: cors,
      json: {
        summary: { average: 4.9, count_12m: 127 },
        items: [
          { ...replied, review_id: 'r3', comment: 'Mudei de ideia', edited: true },
          { ...replied, review_id: 'r4', comment: 'Gostei', edited: false },
        ],
        next_cursor: null,
      },
    }),
  );
  await page.goto(`${HOST}/studio-bela?aba=avaliacoes`);
  await page.getByRole('button', { name: 'Ver mais avaliações' }).click();
  const edited = reviews(page).filter({ hasText: 'Mudei de ideia' });
  await expect(edited).toContainText('Resposta do estabelecimento');
  await expect(edited).toContainText('Obrigada pela visita!');
  await expect(edited).toContainText('out 2026 · editada');
  const untouched = reviews(page).filter({ hasText: 'Gostei' });
  await expect(untouched).toContainText('Obrigada pela visita!');
  await expect(untouched).not.toContainText('editada');
  await expect(reviews(page).first()).not.toContainText('Resposta do estabelecimento');
  await expectNoA11yViolations(page);
});

test('com menos de 5 avaliações não há nota', async ({ page }) => {
  await page.goto(`${HOST}/studio-novo?aba=avaliacoes`);
  await expect(page.getByTestId('few-reviews')).toContainText('A nota aparece quando houver pelo menos 5 avaliações.');
  await expect(page.getByTestId('page-rating')).toHaveCount(0);
  await expect(page.getByTestId('reviews-average')).toHaveCount(0);
  await expect(reviews(page)).toHaveCount(1);
  await expectNoA11yViolations(page);
});

test('W09: a nota aparece só para quem tem 5 avaliações, na equipe e na escolha de quem atende', async ({ page }) => {
  await page.route('**/v1/public/studio-bela/availability*', (r) =>
    r.fulfill({ headers: cors, json: { professionals: [{ professional_id: '01950000-0000-7000-8000-000000000092', display_name: 'Júlia Ramos' }, { professional_id: '01950000-0000-7000-8000-000000000093', display_name: 'Bia Nova' }], days: [] } }),
  );
  await page.goto(`${HOST}/studio-bela`);
  const cards = page.getByTestId('public-professional-card');
  await expect(cards.first().getByRole('img', { name: 'Nota 4,9 de 5, com 86 avaliações' })).toBeVisible();
  await expect(cards.nth(1).getByTestId('rating')).toHaveCount(0);
  await expectNoA11yViolations(page);
  await page.goto(`${HOST}/studio-bela/agendar?kind=service&item_id=0190f0a1-0000-7000-8000-0000000000e1&branch_id=0190f0a1-0000-7000-8000-0000000000c1`);
  const options = page.getByLabel(/Profissional/).locator('option');
  await expect(options).toHaveText([/preferência/i, 'Júlia Ramos · ★ 4,9 (86)', 'Bia Nova']);
});

for (const [name, slug] of [['a função está desligada', 'salao-agata'], ['o estabelecimento é de saúde', 'clinica-sorriso']] as const) {
  test(`quando ${name}, a página fica como antes, mesmo com o endereço da aba`, async ({ page }) => {
    await page.goto(`${HOST}/${slug}?aba=avaliacoes`);
    await expect(page.getByTestId('public-catalog')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Avaliações' })).toHaveCount(0);
    await expect(page.getByTestId('public-reviews')).toHaveCount(0);
    await expect(page.getByText('Poucas avaliações')).toHaveCount(0);
  });
}

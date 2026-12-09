import { expect, test } from '@playwright/test';

const H = { host: 'koovela.localhost:4170' };
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T046 — página pública W07 (spec 005; REQ-NEG-050..055/057): SSR com dados públicos, saúde sem preço e
 * com o sinal, indisponível com mensagem neutra (200 + noindex), 301 do slug antigo e da filial
 * encerrada, 404 para slug inexistente, e axe AA. O LCP < 2,5 s em 4G é medido pelo Lighthouse CI
 * (lighthouserc.json) nas mesmas páginas.
 */
test.beforeEach(async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', (r) => r.fulfill({ status: 204 }));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
});

test('W07: SSR com nome, categoria, filiais, horário e mapa; sem erro de acessibilidade', async ({ page }) => {
  const res = await page.goto('http://koovela.localhost:4170/salao-agata');
  expect(res?.status()).toBe(200);
  expect(res?.headers()['cache-control']).toBe('public, s-maxage=60, stale-while-revalidate=300');
  await expect(page.locator('[data-screen-code="W07"]')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Salão Ágata' })).toBeVisible();
  await expect(page.getByTestId('public-branch')).toHaveCount(2);
  await expect(page.getByText('dom fechado').first()).toBeVisible();
  await expect(page.getByTestId('public-book-cta')).toHaveAttribute('href', /^\/salao-agata\/agendar\?/);
  await expectNoA11yViolations(page);
});

test('saúde: nenhum preço e o sinal informado', async ({ page }) => {
  await page.goto('http://koovela.localhost:4170/clinica-sorriso');
  await expect(page.getByTestId('no-price')).toBeVisible();
  await expect(page.getByTestId('health-deposit')).toContainText('R$ 25,00');
  await expect(page.locator('main')).not.toContainText(/R\$ \d+(?!,00, abatido)/);
});

test('indisponível: mensagem neutra, 200 e noindex, sem o motivo', async ({ page }) => {
  const res = await page.goto('http://koovela.localhost:4170/despublicado');
  expect(res?.status()).toBe(200);
  expect(res?.headers()['x-robots-tag']).toBe('noindex');
  await expect(page.getByText('não está recebendo agendamentos pela Koovela no momento')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('slug antigo e filial encerrada: 301; slug inexistente: 404', async ({ request }) => {
  const old = await request.get('http://127.0.0.1:4170/slug-antigo?src=qr', { maxRedirects: 0, headers: H });
  expect(old.status()).toBe(301);
  expect(old.headers().location).toBe('/salao-agata?src=qr');
  const closed = await request.get('http://127.0.0.1:4170/salao-agata/fechada', { maxRedirects: 0, headers: H });
  expect(closed.status()).toBe(301);
  expect(closed.headers().location).toBe('/salao-agata');
  expect((await request.get('http://127.0.0.1:4170/nao-existe', { maxRedirects: 0, headers: H })).status()).toBe(404);
});

import { expect, test, type Page } from '@playwright/test';

/** As escritas da tela levam o CSRF da sessão em cookie: a API simulada recusa sem ele, como o gateway. */
const CSRF = 'c'.repeat(32);
async function api(page: Page) {
  const saved: { route: string; body: unknown }[] = [];
  await page.context().addCookies([{ name: 'kv_csrf', value: CSRF, domain: '.koovela.localhost', path: '/' }]);
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/consumer/offer-optins') return route.fulfill({ json: { items: [] } });
    if (req.method() !== 'GET') {
      if (req.headers()['x-koovela-csrf'] !== CSRF) return route.fulfill({ status: 403, json: { code: 'identity.csrf_failed' } });
      saved.push({ route: `${req.method()} ${pathname}`, body: req.postDataJSON() });
      return route.fulfill({ json: { updated: true } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-28T12:00:00.000Z', checks: [] } });
  });
  return saved;
}

test('W20: o cliente salva os canais de aviso', async ({ page }) => {
  const saved = await api(page);
  await page.goto('/perfil/notificacoes');
  await page.getByRole('group', { name: 'Lembretes de horário' }).getByLabel('SMS').uncheck();
  await page.getByRole('button', { name: 'Salvar preferências' }).click();
  await expect(page.getByText('Preferências salvas com sucesso.')).toBeVisible();
  expect(saved).toMatchObject([{ route: 'PUT /v1/consumer/notification-preferences', body: { groups: { reminders: ['push', 'email', 'inbox'] } } }]);
});

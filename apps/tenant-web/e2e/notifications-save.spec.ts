import { expect, test, type Page } from '@playwright/test';

/** As escritas da tela levam o CSRF da sessão em cookie: a API simulada recusa sem ele, como o gateway. */
const CSRF = 'c'.repeat(32);
async function api(page: Page) {
  const saved: { route: string; body: unknown }[] = [];
  await page.context().addCookies([{ name: 'kv_csrf', value: CSRF, domain: '.koovela.localhost', path: '/' }]);
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (req.method() !== 'GET') {
      if (req.headers()['x-koovela-csrf'] !== CSRF) return route.fulfill({ status: 403, json: { code: 'identity.csrf_failed' } });
      saved.push({ route: `${req.method()} ${pathname}`, body: req.postDataJSON() });
      return route.fulfill({ json: { updated: true } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-28T12:00:00.000Z', checks: [] } });
  });
  return saved;
}

test('KD6: o colaborador salva as preferências de aviso', async ({ page }) => {
  const saved = await api(page);
  await page.goto('/pro/profile/notifications');
  await page.getByLabel('Novo agendamento (push)').uncheck();
  await page.getByRole('button', { name: 'Salvar preferências' }).click();
  await expect(page.getByText('Preferências salvas com sucesso.')).toBeVisible();
  expect(saved).toEqual([{ route: 'PUT /v1/pro/notification-preferences', body: { new_booking_push: false, changes_push: true, attendance_push: true, security_alerts: true } }]);
});

import { expect, test, type Page } from '@playwright/test';

/** As escritas da tela levam o CSRF da sessão em cookie: a API simulada recusa sem ele, como o gateway. */
const CSRF = 'c'.repeat(32);
async function api(page: Page) {
  const saved: { route: string; body: unknown }[] = [];
  await page.context().addCookies([{ name: 'kv_csrf', value: CSRF, domain: '.koovela.localhost', path: '/' }]);
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/admin/me') return route.fulfill({ json: { account_id: '0190f0a1-0000-7000-8000-0000000000d1', display_name: 'Bruno SRE', email: 'sre@exemplo.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true } });
    if (req.method() !== 'GET') {
      if (req.headers()['x-koovela-csrf'] !== CSRF) return route.fulfill({ status: 403, json: { code: 'identity.csrf_failed' } });
      saved.push({ route: `${req.method()} ${pathname}`, body: req.postDataJSON() });
      return route.fulfill({ json: { updated: true } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-28T12:00:00.000Z', checks: [] } });
  });
  return saved;
}

test('G22: o SRE salva os limites de avisos', async ({ page }) => {
  const saved = await api(page);
  await page.goto('/notifications/limits');
  await page.getByLabel('Limite diário de SMS por tenant').fill('300');
  await page.getByRole('button', { name: 'Salvar limites' }).click();
  await expect(page.getByText('Limites atualizados.')).toBeVisible();
  expect(saved).toEqual([{ route: 'PUT /v1/admin/notification/limits', body: { daily_sms_max: 300, failover_threshold_pct: 10 } }]);
});

import { expect, test, type Page } from '@playwright/test';

/**
 * Menu da Gestão filtrado pela matriz: Notificações (G20, só SRE) e Taxas da Koovela (G26, Financeiro/Ops e SRE)
 * entram na barra lateral. API simulada.
 */
const ME = (profile: string) => ({ account_id: '0190f0a1-0000-7000-8000-0000000000c9', display_name: 'Rafael Lima', email: 'rafael@sintetico.test', profile, support_level: null, state: 'active', mfa_enrolled: true });

async function mockApi(page: Page, profile: string) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: ME(profile) });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-18T12:00:00.000Z', checks: [] } });
  });
}

const cases: ReadonlyArray<readonly [string, boolean, boolean]> = [
  ['sre', true, true],
  ['finance_ops', false, true],
  ['growth', false, false],
];

for (const [profile, notifications, fees] of cases) {
  test(`${profile}: Notificações ${notifications ? 'visível' : 'oculto'}, Taxas ${fees ? 'visível' : 'oculto'}`, async ({ page }) => {
    await mockApi(page, profile);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Visão geral' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Notificações' })).toHaveCount(notifications ? 1 : 0);
    await expect(nav.getByRole('link', { name: 'Taxas da Koovela' })).toHaveCount(fees ? 1 : 0);
  });
}

test('Taxas da Koovela abre a tela G26', async ({ page }) => {
  await mockApi(page, 'finance_ops');
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Taxas da Koovela' }).click();
  await expect(page.locator('[data-screen-code="G26"]')).toBeVisible();
});

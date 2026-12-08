import { expect, test } from '@playwright/test';
import { expectNoA11yViolations, expectScreen } from '@koovela/testing/a11y';
import { navItems } from '@koovela/ui-web';

/** Painel do cliente (menu lateral P01…P26 com seletor de filial) e modo desktop /pro (KD1/KD3/KD4/KD5). */
const tenant = navItems('tenant-web', { homeKey: 'home' });
const pro = navItems('pro-desktop', { basePath: '/pro', homeKey: 'agenda' });

for (const item of [...tenant, ...pro]) {
  test(`${item.screen} ${item.path}`, async ({ page }) => {
    await expectScreen(page, item.path, item.screen);
    await expectNoA11yViolations(page);
  });
}

test('seletor de filial no cabeçalho do painel', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: 'b1', name: 'Studio', slug: 'studio', vertical_code: 'nails', state: 'draft', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [{ branch_id: 'br1', name: 'Unidade Moinhos', state: 'active', timezone: 'America/Sao_Paulo', slug: null, address_display: null, contact_phone: null, cloned_from_branch_id: null }] } });
    if (pathname === '/v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
  await page.goto('/');
  const combo = page.getByRole('combobox', { name: 'Filial' });
  await expect(combo).toBeVisible();
  await expect(combo).toContainText('Unidade Moinhos');
});

test('onboarding O01–O05 fora do menu', async ({ page }) => {
  for (const code of ['O01', 'O02', 'O03', 'O04', 'O05']) {
    await expectScreen(page, `/onboarding/${code.toLowerCase()}`, code);
  }
  await page.goto('/');
  await expect(page.getByRole('navigation').getByRole('link', { name: /onboarding/i })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

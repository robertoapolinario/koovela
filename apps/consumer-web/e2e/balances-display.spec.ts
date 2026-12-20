import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T058 / T079 — W07 exibe nome do pacote, disponíveis, reservadas, usadas e validade sem erros de a11y. */
test('W07 exibe saldos enriquecidos com nome do pacote, reservadas, usadas e validade', async ({ page }) => {
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (url.pathname === '/v1/consumer/businesses/salao-agata/balances') {
      return route.fulfill({
        status: 200,
        json: {
          items: [
            {
              account_id: '01950000-0000-7000-8000-0000000000a1',
              package_name: 'Pacote 5 Escovas',
              balance: 4,
              reserved: 1,
              available: 3,
              used: 1,
              expires_at: '2027-06-30T15:00:00.000Z',
            },
            {
              account_id: '01950000-0000-7000-8000-0000000000a2',
              balance: 2,
              reserved: 0,
              available: 2,
              used: 0,
              expires_at: null,
            },
          ],
        },
      });
    }
    return route.fulfill({ status: 204 });
  });

  await page.goto('http://koovela.localhost:4170/salao-agata');
  await expect(page.locator('[data-screen-code="W07"]')).toBeVisible();
  await expect(page.getByTestId('my-balances')).toBeVisible();

  const items = page.getByTestId('my-balance');
  await expect(items).toHaveCount(2);

  await expect(items.nth(0).getByTestId('my-balance-name')).toHaveText('Pacote 5 Escovas');
  await expect(items.nth(0).getByTestId('my-balance-available')).toHaveText('3 de 4 sessões disponíveis');
  await expect(items.nth(0).getByTestId('my-balance-reserved')).toHaveText('Reservadas: 1');
  await expect(items.nth(0).getByTestId('my-balance-used')).toHaveText('Usadas: 1');
  await expect(items.nth(0).getByTestId('my-balance-expiry')).toHaveText('Vencem em 30/06/2027');

  await expect(items.nth(1).getByTestId('my-balance-name')).toHaveText('Pacote de sessões');
  await expect(items.nth(1).getByTestId('my-balance-available')).toHaveText('2 de 2 sessões disponíveis');
  await expect(items.nth(1).getByTestId('my-balance-reserved')).toHaveText('Reservadas: 0');
  await expect(items.nth(1).getByTestId('my-balance-used')).toHaveText('Usadas: 0');
  await expect(items.nth(1).getByTestId('my-balance-expiry')).toHaveText('Sem validade');

  await expectNoA11yViolations(page);
});

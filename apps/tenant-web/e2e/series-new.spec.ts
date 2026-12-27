import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P06 › Nova série (spec 013 US1, T016): a equipe cria a série a partir do agendamento confirmado. API simulada. */
const BUSINESS = '0190f0a1-0000-7000-8000-00000000000b';
const APPT = '0190f0a1-0000-7000-8000-000000000091';

test('P06-new: cria a série semanal de 6 vezes a partir do agendamento com axe AA', async ({ page }) => {
  const sent: unknown[] = [];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: BUSINESS, name: 'Studio', slug: 'studio', vertical_code: 'nails', state: 'active', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [] } });
    if (pathname === '/v1/tenant/series' && req.method() === 'POST') {
      sent.push(req.postDataJSON());
      return route.fulfill({ status: 201, json: { series_id: '0190f0a1-0000-7000-8000-000000000077', state: 'active', occurrences: [] } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-16T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto(`/series/new?appointment_id=${APPT}`);
  await expect(page.locator('[data-screen-code="P06-new"]')).toBeVisible();
  await expect(page.getByLabel('Agendamento de origem (código)')).toHaveValue(APPT);
  await page.getByLabel('Quantas vezes (2 a 52)').fill('6');
  await expectNoA11yViolations(page);
  await page.getByTestId('series-new-submit').click();
  await expect(page).toHaveURL(/\/agenda$/);
  expect(sent).toEqual([{ appointment_id: APPT, frequency: 'weekly', ends: 'after_n', after_n: 6, payment_mode: 'on_site' }]);
});

test('P06-new: com consumer_id, lista pacotes com saldo do cliente e cria a série usando pacote com axe AA', async ({ page }) => {
  const CONSUMER = '0190f0a1-0000-7000-8000-0000000000c1';
  const PKG_ACTIVE = '0190f0a1-0000-7000-8000-0000000000a1';
  const PKG_EMPTY = '0190f0a1-0000-7000-8000-0000000000a2';
  const PKG_EXPIRED = '0190f0a1-0000-7000-8000-0000000000a3';
  const sent: unknown[] = [];

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: BUSINESS, name: 'Studio', slug: 'studio', vertical_code: 'nails', state: 'active', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [] } });
    if (pathname === `/v1/tenant/consumers/${CONSUMER}/balances` && req.method() === 'GET') {
      return route.fulfill({
        json: {
          items: [
            { account_id: PKG_ACTIVE, balance: 8, reserved: 0, available: 8, package_name: 'Pilates 10', expires_at: '2031-01-01T00:00:00.000Z' },
            { account_id: PKG_EMPTY, balance: 0, reserved: 0, available: 0, package_name: 'Pilates 5', expires_at: '2031-01-01T00:00:00.000Z' },
            { account_id: PKG_EXPIRED, balance: 4, reserved: 0, available: 4, package_name: 'Pilates antigo', expires_at: '2020-01-01T00:00:00.000Z' },
          ],
        },
      });
    }
    if (pathname === '/v1/tenant/series' && req.method() === 'POST') {
      sent.push(req.postDataJSON());
      return route.fulfill({ status: 201, json: { series_id: '0190f0a1-0000-7000-8000-000000000078', state: 'active', occurrences: [] } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-16T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto(`/series/new?appointment_id=${APPT}&consumer_id=${CONSUMER}`);
  await expect(page.locator('[data-screen-code="P06-new"]')).toBeVisible();
  await page.getByLabel('Pagamento das próximas vezes').selectOption('package');
  await expect(page.getByLabel(/^Pacote/).locator('option')).toHaveText(['Pilates 10 (8 disponíveis)']);
  await expectNoA11yViolations(page);
  await page.getByTestId('series-new-submit').click();
  await expect(page).toHaveURL(/\/agenda$/);
  expect(sent).toEqual([{ appointment_id: APPT, frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'package', package_account_id: PKG_ACTIVE }]);
});

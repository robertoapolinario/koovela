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

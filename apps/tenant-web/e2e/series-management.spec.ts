import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P06 · Gestão de séries recorrentes (Spec 013 US5, T032): filtros e resolução de conflito em ≤ 30 s (SC-007). API simulada. */
const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000021';
const PRO2 = '01950000-0000-7000-8000-000000000022';
const SERIES = '01950000-0000-7000-8000-000000000066';

test('P06: filtra por profissional e conflito e resolve o conflito escolhendo outro horário, com axe AA', async ({ page }) => {
  let resolved = false;
  const queries: string[] = [];
  const chosen: unknown[] = [];
  const series = () => ({
    series_id: SERIES,
    state: 'active',
    professional_id: PRO,
    local_time: '10:00',
    timezone: 'America/Sao_Paulo',
    rule: { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' },
    occurrences: [
      {
        sequence: 3,
        planned_start: '2030-08-19T13:00:00.000Z',
        state: resolved ? 'materialized' : 'in_conflict',
        appointment_id: resolved ? '01950000-0000-7000-8000-000000000103' : null,
        alternatives: resolved ? [] : [{ start: '2030-08-19T15:00:00.000Z', professional_id: PRO }],
        conflict_deadline: resolved ? null : '2030-08-18T13:00:00.000Z',
      },
    ],
  });

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/tenant/businesses') {
      return route.fulfill({ json: { items: [{ business_id: B, name: 'Salão Ágata', slug: 'salao-agata', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
    }
    if (key === 'GET /v1/tenant/branches') {
      return route.fulfill({ json: { items: [{ branch_id: BR, business_id: B, name: 'Unidade Centro', slug: 'centro', state: 'active', timezone: 'America/Sao_Paulo' }] } });
    }
    if (key === 'GET /v1/tenant/professionals') {
      return route.fulfill({
        json: {
          items: [
            { professional_id: PRO, display_name: 'Camila Manicure' },
            { professional_id: PRO2, display_name: 'Bruna Cabelo' },
          ],
          next_cursor: null,
        },
      });
    }
    if (key === 'GET /v1/tenant/series') {
      queries.push(url.search);
      const conflictOnly = url.searchParams.get('in_conflict') === 'true';
      const byOther = url.searchParams.get('professional_id') === PRO2;
      return route.fulfill({ json: { items: byOther || (conflictOnly && resolved) ? [] : [series()] } });
    }
    if (key === `POST /v1/series/${SERIES}/occurrences/3/choose-alternative`) {
      chosen.push(req.postDataJSON());
      resolved = true;
      return route.fulfill({ json: series() });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-17T00:00:00.000Z', checks: [], flags: {} } });
  });

  const started = Date.now();
  await page.goto('/series');
  await expect(page.locator('[data-screen-code="P06"]')).toBeVisible();
  await expect(page.getByTestId('p06-series')).toHaveCount(1);
  await expectNoA11yViolations(page);

  await page.getByLabel(/^Profissional/).selectOption(PRO2);
  await expect(page.getByTestId('p06-series')).toHaveCount(0);
  await page.getByLabel(/^Profissional/).selectOption(PRO);
  await page.getByLabel('Só com conflito').check();
  await expect(page.getByTestId('p06-series')).toHaveCount(1);

  await page.getByTestId('p06-alternatives').getByRole('button').first().click();
  await expect(page.getByTestId('p06-series')).toHaveCount(0);
  expect(Date.now() - started).toBeLessThan(30_000);
  expect(chosen).toEqual([{ scope: 'this', alternative_index: 0 }]);
  expect(queries.some((q) => q.includes(`professional_id=${PRO2}`))).toBe(true);
  expect(queries.some((q) => q.includes('in_conflict=true'))).toBe(true);
});

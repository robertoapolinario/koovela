import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P06 e KD1 · Configuração das séries, horários fixos e marca "série n/N" (013, T047/T048; REQ-SER-002/043/051). API simulada. */
const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000021';
const PRO2 = '01950000-0000-7000-8000-000000000022';
const PRO3 = '01950000-0000-7000-8000-000000000023';
const APPT = '01950000-0000-7000-8000-000000000091';

const series = (n: number, professional_id: string, state = 'active') => ({
  series_id: `01950000-0000-7000-8000-0000000001${n}0`,
  state,
  professional_id,
  local_time: '10:00',
  timezone: 'America/Sao_Paulo',
  rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' },
  occurrences: [],
});
const all = [series(1, PRO2), series(2, PRO), series(3, PRO), series(4, PRO3, 'ended')];

test('P06: conta os horários fixos sem depender do filtro e grava a configuração das séries, com axe AA', async ({ page }) => {
  let settings = { business_id: B, consumer_create_allowed: true, no_show_pause_threshold: 2, updated_at: null as string | null };
  const saved: unknown[] = [];
  let forbidden = false;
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
            { professional_id: PRO2, display_name: 'Bruna Cabelo' },
            { professional_id: PRO, display_name: 'Camila Manicure' },
            { professional_id: PRO3, display_name: 'Lia Prado' },
          ],
          next_cursor: null,
        },
      });
    }
    if (key === 'GET /v1/tenant/series') {
      const pro = url.searchParams.get('professional_id');
      const state = url.searchParams.get('state');
      return route.fulfill({ json: { items: all.filter((s) => (!pro || s.professional_id === pro) && (!state || s.state === state)) } });
    }
    if (url.pathname === '/v1/tenant/series/settings') {
      if (forbidden) return route.fulfill({ status: 403, contentType: 'application/problem+json', body: JSON.stringify({ code: 'authz.forbidden', detail: 'Você não tem acesso a esta ação.' }) });
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as typeof settings;
        saved.push(body);
        settings = { ...settings, ...body, updated_at: '2026-12-26T00:00:00.000Z' };
      } else expect(url.searchParams.get('business_id')).toBe(B);
      return route.fulfill({ json: settings });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-17T00:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto('/series');
  const rows = page.getByTestId('p06-fixed').getByRole('listitem');
  await expect(rows).toHaveText(['Camila Manicure2 séries ativas', 'Bruna Cabelo1 série ativa']);
  await expectNoA11yViolations(page);
  await page.getByLabel(/^Profissional/).selectOption(PRO2);
  await expect(page.getByTestId('p06-series')).toHaveCount(1);
  await expect(rows).toHaveCount(2);

  await page.getByRole('link', { name: 'Configurar séries' }).click();
  await expect(page.locator('[data-screen-code="P06-settings"]')).toBeVisible();
  const allow = page.getByRole('switch', { name: 'O cliente pode criar séries pelo app e pelo site' });
  await expect(allow).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('button', { name: '2', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expectNoA11yViolations(page);
  await allow.click();
  await page.getByRole('button', { name: '4', exact: true }).click();
  await page.getByTestId('series-settings-save').click();
  await expect(page.getByText('Configuração das séries salva.')).toBeVisible();
  expect(saved).toEqual([{ business_id: B, consumer_create_allowed: false, no_show_pause_threshold: 4 }]);

  forbidden = true;
  await page.reload();
  await expect(page.getByText('Você não tem acesso a esta ação.')).toBeVisible();
  await expect(page.getByTestId('series-settings-save')).toBeDisabled();
});

test('KD1: mostra a duração e a marca "série 3/10", e segue sem a marca quando a consulta falha', async ({ page }) => {
  let marksUp = true;
  await page.route('**/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/pro/agenda') {
      return route.fulfill({
        json: {
          professional_id: PRO,
          synced_at: '2026-08-10T12:00:00.000Z',
          items: [
            { appointment_id: APPT, state: 'CONFIRMADO', service_name: 'Escova', consumer_display_name: 'Ana', start_at: '2026-08-10T14:00:00.000Z', end_at: '2026-08-10T14:40:00.000Z', timezone: 'America/Sao_Paulo' },
          ],
        },
      });
    }
    if (pathname === '/v1/pro/series-marks') {
      return marksUp ? route.fulfill({ json: { items: [{ appointment_id: APPT, series_id: series(1, PRO).series_id, sequence: 3, occurrence_count: 10 }] } }) : route.abort();
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-17T00:00:00.000Z', checks: [], flags: {} } });
  });
  await page.goto('/pro');
  await expect(page.getByText('Escova · 40 min · série 3/10')).toBeVisible();
  await expectNoA11yViolations(page);
  marksUp = false;
  await page.reload();
  await expect(page.getByText('Escova · 40 min', { exact: true })).toBeVisible();
});

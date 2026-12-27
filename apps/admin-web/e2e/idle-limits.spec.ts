import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T051 (spec 014, US4; D61): G29, limites do horário ocioso, com a API simulada (Figma 220:20146). */
const ACCOUNT = '01950000-0000-7000-8000-000000000091';
const V1 = { version: 1, author_id: null as string | null, created_at: '2026-12-01T12:00:00.000Z', discount_bps_max: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_consumer_week: 2, eligible_since_days_max: 180 };

async function api(page: Page, profile = 'growth') {
  const saves: unknown[] = [];
  let confirmed = false;
  let versions = [V1];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === 'GET /v1/admin/me') return route.fulfill({ json: { account_id: ACCOUNT, display_name: 'Rafael Lima', email: 'rafael@sintetico.test', profile, support_level: null, state: 'active', mfa_enrolled: true } });
    if (key === 'GET /v1/admin/idle-limits') return route.fulfill({ json: { current: versions[0], versions } });
    if (key === 'POST /v1/auth/step-up') {
      confirmed = (req.postDataJSON() as { code: string }).code === '123456';
      return confirmed ? route.fulfill({ json: { valid_until: '2026-12-27T12:15:00.000Z' } }) : route.fulfill({ status: 401, json: { code: 'identity.mfa_invalid', detail: 'Código incorreto.' } });
    }
    if (key === 'PUT /v1/admin/idle-limits') {
      if (!confirmed) return route.fulfill({ status: 403, json: { code: 'identity.step_up_required' } });
      const { justification, ...values } = req.postDataJSON() as { justification: string } & Omit<typeof V1, 'version' | 'author_id' | 'created_at'>;
      saves.push({ justification, ...values });
      versions = [{ ...values, version: 2, author_id: ACCOUNT, created_at: '2026-12-10T12:00:00.000Z' }, ...versions];
      return route.fulfill({ json: versions[0] });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-18T12:00:00.000Z', checks: [] } });
  });
  return saves;
}

test('o Comercial grava uma versão nova com justificativa e segundo fator, com axe AA', async ({ page }) => {
  const saves = await api(page);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Horário ocioso' }).click();
  await expect(page.getByLabel('Desconto máximo (%)')).toHaveValue('50');
  const versions = page.getByRole('list', { name: 'Versões' }).getByRole('listitem');
  await expect(versions).toHaveText(['v1 · em vigorDesde 01/12/2026, inicial50% · 2 por semana · 2 a 48 h antes · 180 dias']);
  await expectNoA11yViolations(page);

  await page.getByLabel('Desconto máximo (%)').fill('40');
  // Sem a justificativa, o formulário não sai.
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  await expect(page.getByTestId('g29-step-up')).toHaveCount(0);
  await page.getByLabel('Justificativa').fill('Revisão do desconto máximo');
  await page.getByLabel('Antecedência máxima (horas)').fill('2');
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  await expect(page.getByRole('alert')).toContainText('A antecedência máxima precisa ser maior que a mínima.');
  await page.getByLabel('Antecedência máxima (horas)').fill('24');
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();

  const confirm = page.getByRole('button', { name: 'Confirmar e salvar' });
  await expect(confirm).toBeDisabled();
  await page.getByTestId('otp').fill('000000');
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Código incorreto.');
  await page.getByTestId('otp').fill('123456');
  await expectNoA11yViolations(page);
  await confirm.click();
  await expect(page.getByText('Versão 2 em vigor.')).toBeVisible();
  await expect(versions).toHaveCount(2);
  await expect(versions.nth(0)).toContainText('v2 · em vigorDesde 10/12/2026');
  await expect(versions.nth(1)).toContainText('v1De 01/12/2026 a 10/12/2026, inicial');
  expect(saves).toEqual([{ justification: 'Revisão do desconto máximo', discount_bps_max: 4000, max_offers_per_consumer_week: 2, lead_min_hours: 2, lead_max_hours: 24, eligible_since_days_max: 180 }]);
});

for (const [profile, visible] of [['sre', true], ['support', false], ['finance_ops', false]] as const) {
  test(`${profile}: Horário ocioso ${visible ? 'aparece' : 'não aparece'} no menu`, async ({ page }) => {
    await api(page, profile);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Visão geral' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Horário ocioso' })).toHaveCount(visible ? 1 : 0);
  });
}

import { expect, test, type Page } from '@playwright/test';

/** Issue #255 — G09: exige 2FA recente, abre campo de código OTP, recusa código inválido e retenta após step-up. */
const sampleFlag = {
  flag_key: 'platform.example_banner',
  type: 'release',
  description: 'Flag de teste para step-up',
  owner: 'sre',
  safe_value: false,
  remove_by: '2027-03-31',
  state: 'active',
  version: 3,
  last_evaluated_at: null,
  client: true,
  environments: {
    production: { config: { default: false, percentage: 2500 }, affected_tenants: 4 },
    dev: { config: { default: false }, affected_tenants: 0 },
  },
};

async function mockApiWithStepUp(page: Page) {
  let stepUpDone = false;
  const calls: string[] = [];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/admin/me') {
      return route.fulfill({
        json: {
          account_id: '0190f0a1-0000-7000-8000-0000000000d1',
          display_name: 'Bruno SRE',
          email: 'sre@exemplo.test',
          profile: 'sre',
          support_level: null,
          state: 'active',
          mfa_enrolled: true,
        },
      });
    }
    if (url.pathname === '/v1/admin/flags') {
      return route.fulfill({ json: { items: [sampleFlag] } });
    }
    if (url.pathname.endsWith('/versions')) {
      return route.fulfill({
        json: {
          items: [
            {
              version: 3,
              environment: 'production',
              config: { default: false, percentage: 2500 },
              author_id: '0190f0a1-0000-7000-8000-0000000000d1',
              justification: 'piloto',
              created_at: '2026-11-28T10:00:00.000Z',
              reverted_from: null,
            },
            {
              version: 2,
              environment: 'production',
              config: { default: false },
              author_id: '0190f0a1-0000-7000-8000-0000000000d1',
              justification: 'desligada',
              created_at: '2026-11-27T10:00:00.000Z',
              reverted_from: null,
            },
          ],
        },
      });
    }
    if (url.pathname === '/v1/auth/step-up' && method === 'POST') {
      const body = route.request().postDataJSON() as { method?: string; code?: string };
      calls.push(`step-up:${body.code}`);
      if (body.code !== '123456') {
        return route.fulfill({
          status: 401,
          json: { code: 'identity.invalid_mfa', detail: 'Código inválido.' },
        });
      }
      stepUpDone = true;
      return route.fulfill({ json: { elevated_until: '2026-12-28T20:00:00.000Z' } });
    }
    if (url.pathname.startsWith('/v1/admin/flags/') && method === 'PUT') {
      const body = route.request().postDataJSON() as { dry_run?: boolean };
      if (!body.dry_run && !stepUpDone) {
        calls.push('put:step_up_required');
        return route.fulfill({
          status: 403,
          json: { code: 'identity.step_up_required', detail: 'Reautenticação necessária.' },
        });
      }
      calls.push(`put:${body.dry_run ? 'dry_run' : 'save'}`);
      return route.fulfill({
        json: {
          flag_key: sampleFlag.flag_key,
          version: body.dry_run ? 3 : 4,
          affected_tenants: 16,
          dry_run: Boolean(body.dry_run),
        },
      });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-28T12:00:00.000Z', checks: [] } });
  });
  return calls;
}

test('G09 (#255): pede 2FA com campo OTP, bloqueia código inválido e salva após código válido', async ({ page }) => {
  const calls = await mockApiWithStepUp(page);
  await page.goto('/feature-flags');
  await page.getByRole('button', { name: 'platform.example_banner' }).click();
  await page.getByLabel('Ligada para todos por padrão').check();
  await page.getByLabel('Justificativa').fill('ativando flag com step-up 2FA');
  await page.getByRole('button', { name: 'Ver tenants afetados' }).click();
  await expect(page.getByTestId('flag-preview')).toContainText('16 tenant');

  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  const stepUpPanel = page.getByTestId('flag-step-up');
  await expect(stepUpPanel).toBeVisible();

  // Código inválido mantém o prompt aberto e não salva
  const otp = stepUpPanel.locator('input');
  await otp.first().fill('000000');
  await page.getByRole('button', { name: 'Confirmar e continuar' }).click();
  await expect(page.getByText('Código inválido.')).toBeVisible();
  await expect(stepUpPanel).toBeVisible();

  // Código válido executa /v1/auth/step-up e reenvia PUT
  await otp.first().fill('123456');
  await page.getByRole('button', { name: 'Confirmar e continuar' }).click();
  await expect(page.getByText(/Nova versão salva/)).toBeVisible();

  expect(calls).toEqual(['put:dry_run', 'put:step_up_required', 'step-up:000000', 'step-up:123456', 'put:save']);
});

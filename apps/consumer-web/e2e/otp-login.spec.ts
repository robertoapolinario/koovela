import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T025 — W05 (Figma 47:182): etapa 1 completa e volta à ação de origem; "reenviar" só após 60 s;
 * contato do suporte depois de 3 falhas de entrega. A API é simulada na rede do navegador.
 */
const CHALLENGE = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eaa';

async function mockApi(page: Page, state: { failures: number; requests: unknown[]; verified: unknown[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().postDataJSON() as unknown;
    if (url.pathname === '/v1/auth/otp/request') {
      state.requests.push(body);
      return route.fulfill({ status: 202, json: { challenge_id: CHALLENGE, resend_after_seconds: 60 } });
    }
    if (url.pathname === `/v1/auth/otp/${CHALLENGE}/delivery`) return route.fulfill({ json: { delivery_failures: state.failures, show_support_contact: state.failures >= 3 } });
    if (url.pathname === '/v1/auth/otp/verify') {
      state.verified.push(body);
      return route.fulfill({ json: { session_id: CHALLENGE, kind: 'consumer', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z' } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

async function requestCode(page: Page) {
  await page.goto('/entrar?volta=/loyalty');
  await expect(page.locator('[data-screen-code]')).toHaveAttribute('data-screen-code', 'W05');
  await page.getByLabel('Nome').fill('Ana Souza');
  await page.getByLabel('Celular').fill('11987654321');
  await expect(page.getByLabel('Celular')).toHaveValue('(11) 98765-4321');
  await page.getByRole('button', { name: 'Receber código por SMS' }).click();
  await expect(page.getByText('Enviamos um código por SMS para (11) 9••••-4321')).toBeVisible();
}

test('W05: etapa 1 completa, acessível, e volta à origem', async ({ page }) => {
  const state = { failures: 0, requests: [] as unknown[], verified: [] as unknown[] };
  await mockApi(page, state);
  await page.goto('/entrar');
  await expectNoA11yViolations(page);
  await requestCode(page);
  expect(state.requests).toEqual([{ phone: '+5511987654321', name: 'Ana Souza' }]);
  await expectNoA11yViolations(page);
  await page.getByLabel('Código de 6 dígitos').fill('482913');
  await page.getByRole('button', { name: 'Verificar e continuar' }).click();
  await expect(page).toHaveURL(/\/loyalty$/);
  expect(state.verified).toEqual([{ challenge_id: CHALLENGE, code: '482913', surface: 'consumer_web' }]);
});

test('W05: "reenviar" só depois de 60 s; suporte depois de 3 falhas de entrega', async ({ page }) => {
  const state = { failures: 0, requests: [] as unknown[], verified: [] as unknown[] };
  await mockApi(page, state);
  await page.clock.install();
  await requestCode(page);
  await expect(page.getByTestId('resend-countdown')).toHaveText('Reenviar código em 1:00');
  await expect(page.getByRole('button', { name: 'Reenviar código' })).toHaveCount(0);
  state.failures = 3;
  await page.clock.runFor(30_000);
  await expect(page.getByTestId('support-contact')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reenviar código' })).toHaveCount(0);
  await page.clock.runFor(31_000);
  await expect(page.getByRole('button', { name: 'Reenviar código' })).toBeVisible();
});

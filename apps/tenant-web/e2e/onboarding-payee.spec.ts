import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T018 / T019 (Spec 012 US1): telas de cadastro de recebedor e KYC
 * - O05-payee: /onboarding/payee (estabelecimento)
 * - KD5-payee: /pro/profile/payee (colaborador)
 */
test('O05-payee: renderiza formulário de recebedor do estabelecimento e passa no axe', async ({ page }) => {
  await page.goto('/onboarding/payee');
  await expect(page.getByRole('heading', { name: /Recebedor e KYC \(O05\)/i })).toBeVisible();
  await expect(page.getByLabel('Nome ou Razão Social')).toBeVisible();
  await expect(page.getByLabel('CPF ou CNPJ')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Enviar para verificação' }).click();
  await expect(page.getByRole('status')).toContainText('em análise');
});

test('KD5-payee: renderiza formulário de recebedor do colaborador e passa no axe', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
  await page.goto('/pro/profile/payee');
  await expect(page.getByRole('heading', { name: /Dados bancários do colaborador/i })).toBeVisible();
  await expect(page.getByLabel('CPF ou CNPJ')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Salvar recebedor' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'verificação' })).toBeVisible();
});

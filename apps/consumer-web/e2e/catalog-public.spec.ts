import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T045 — vitrine pública W07 + W08 no web consumidor (`consumer-web`):
 * estética exibe serviços, combos com economia e pacotes online com preços e detalhe W08 (CDC);
 * saúde (`clinica-sorriso`) NUNCA exibe preços nem pacotes `on_site_only` em W07 nem W08, com axe AA.
 */
test.beforeEach(async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', (r) => r.fulfill({ status: 204 }));
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
});

test('W07 e W08 estética: serviços, combo com economia e pacote com regra CDC', async ({ page }) => {
  await page.goto('http://koovela.localhost:4170/salao-agata');
  await expect(page.getByTestId('public-catalog')).toBeVisible();
  await expect(page.getByTestId('public-catalog-item')).toHaveCount(4);
  await expect(page.getByText('Corte + Escova')).toBeVisible();
  await expect(page.getByText('5 Escovas')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('link', { name: /5 Escovas/ }).click();
  await expect(page.locator('[data-screen-code="W08"]')).toBeVisible();
  await expect(page.getByText('Cancelamento em até 7 dias sem uso: reembolso integral.')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('W07 e W08 saúde: zero preço nos serviços/itens e sem pacote on_site_only', async ({ page }) => {
  await page.goto('http://koovela.localhost:4170/clinica-sorriso');
  await expect(page.getByTestId('public-catalog')).toBeVisible();
  await expect(page.getByText('Avaliação odontológica')).toBeVisible();
  await expect(page.locator('[data-testid="public-catalog"]')).not.toContainText('R$');

  await page.getByRole('link', { name: /Avaliação odontológica/ }).click();
  await expect(page.locator('[data-screen-code="W08"]')).toBeVisible();
  await expect(page.getByTestId('no-price')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('R$');
  await expectNoA11yViolations(page);
});

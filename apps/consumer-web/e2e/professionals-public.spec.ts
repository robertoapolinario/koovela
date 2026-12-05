import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

test('W09: vitrine pública exibe equipe sem dados pessoais e conselho em saúde com AA', async ({ page }) => {
  await page.goto('http://koovela.localhost:4170/salao-agata');
  await expect(page.locator('[data-testid="screen-W09"]')).toBeVisible();
  await expect(page.getByTestId('public-professional-card')).toContainText('Camila Manicure');
  await expectNoA11yViolations(page);

  await page.goto('http://koovela.localhost:4170/clinica-sorriso');
  await expect(page.locator('[data-testid="screen-W09"]')).toBeVisible();
  await expect(page.getByTestId('public-professional-card')).toContainText('Dra. Helena Costa');
  await expect(page.getByTestId('public-professional-card')).toContainText('CRO 12345-SP');
  await expectNoA11yViolations(page);
});

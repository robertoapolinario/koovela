import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const SERIES = '01950000-0000-7000-8000-000000000078';

/** W16 · pausar, retomar e encerrar a série (013 US4, T030). API simulada. */
test('W16: pausa até uma data, retoma e encerra com as multas mostradas antes, com axe AA', async ({ page }) => {
  let state = 'active';
  const sent: { command: string; body: unknown }[] = [];
  const series = () => ({
    series_id: SERIES,
    state,
    rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' },
    local_time: '10:00',
    timezone: 'America/Sao_Paulo',
    occurrences: [],
  });
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (req.method() === 'GET' && pathname === '/v1/consumer/series') return route.fulfill({ json: { items: [series()] } });
    const m = pathname.match(/^\/v1\/series\/[^/]+\/(pause|resume|end)$/);
    if (req.method() === 'POST' && m) {
      const command = m[1]!;
      const body = req.postDataJSON() as { fees_ack?: boolean };
      sent.push({ command, body });
      if (command === 'end' && !body.fees_ack) {
        return route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'series.fees_ack_required', title: 'Confirme as multas', detail: 'Cancelar estas vezes gera multas de R$ 40,00.' }),
        });
      }
      state = command === 'pause' ? 'paused' : command === 'resume' ? 'active' : 'ended';
      return route.fulfill({ json: series() });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto('/series');
  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  await page.getByLabel('Pausar até (no máximo 90 dias)').fill('2030-09-30');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByText('Pausada', { exact: false })).toBeVisible();

  await page.getByRole('button', { name: 'Retomar' }).click();
  await expect(page.getByTestId('series-actions')).toBeVisible();

  await page.getByTestId('series-end').click();
  await expect(page.getByText('R$ 40,00')).toBeVisible();
  await page.getByTestId('series-end').click();
  await expect(page.getByTestId('series-ended-invite')).toBeVisible();
  await expectNoA11yViolations(page);

  expect(sent).toEqual([
    { command: 'pause', body: { until: '2030-09-30' } },
    { command: 'resume', body: {} },
    { command: 'end', body: { fees_ack: false } },
    { command: 'end', body: { fees_ack: true } },
  ]);
});

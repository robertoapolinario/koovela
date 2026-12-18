import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const SERIES = '01950000-0000-7000-8000-000000000077';
const PRO = '01950000-0000-7000-8000-000000000021';

const occurrence = (seq: number, state: string, alternatives: { start: string; professional_id: string }[] = []) => ({
  sequence: seq,
  planned_start: new Date(Date.UTC(2030, 7, 5 + 7 * seq, 13)).toISOString(),
  state,
  appointment_id: state === 'materialized' ? `01950000-0000-7000-8000-00000000010${seq}` : null,
  alternatives,
  conflict_deadline: state === 'in_conflict' ? new Date(Date.UTC(2030, 7, 4 + 7 * seq, 13)).toISOString() : null,
});

test('W16: ocorrência em conflito mostra até 3 horários e a escolha vira agendamento (013 US2) com axe AA', async ({ page }) => {
  let chosen: unknown = null;
  const alternatives = [
    { start: '2030-08-26T15:00:00.000Z', professional_id: PRO },
    { start: '2030-08-27T13:00:00.000Z', professional_id: PRO },
  ];
  const series = () => ({
    series_id: SERIES,
    state: 'active',
    rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' },
    local_time: '10:00',
    timezone: 'America/Sao_Paulo',
    occurrences: [occurrence(1, 'materialized'), occurrence(2, 'materialized'), occurrence(3, chosen ? 'materialized' : 'in_conflict', chosen ? [] : alternatives)],
  });
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: [series()] } });
    if (key === `POST /v1/series/${SERIES}/occurrences/3/choose-alternative`) {
      expect(req.headers()['idempotency-key']).toBeTruthy();
      chosen = req.postDataJSON();
      return route.fulfill({ json: series() });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('/series');
  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  const alts = page.getByTestId('series-alternatives');
  await expect(alts.getByRole('button')).toHaveCount(2);
  await expectNoA11yViolations(page);
  await alts.getByRole('button').nth(1).click();
  await expect(page.getByTestId('series-alternatives')).toHaveCount(0);
  expect(chosen).toEqual({ scope: 'this', alternative_index: 1 });
});

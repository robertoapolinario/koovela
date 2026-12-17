import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000093';
const SERIES = '01950000-0000-7000-8000-000000000077';

const appt = {
  appointment_id: APPT,
  business_id: BIZ,
  branch_id: BR,
  item_kind: 'service',
  item_id: '01950000-0000-7000-8000-000000000011',
  state: 'CONFIRMADO',
  business: { name: 'Salão Ágata', slug: 'salao-agata' },
  branch: { name: 'Unidade Centro', address_full: 'Rua Augusta, 500 - Centro', neighborhood: 'Centro', geo_point: null },
  service_name: 'Corte Feminino',
  professional: { professional_id: PRO, display_name: 'Camila Manicure' },
  start_at: '2030-08-19T13:00:00.000Z',
  end_at: '2030-08-19T13:45:00.000Z',
  timezone: 'America/Sao_Paulo',
  hold_expires_at: null,
  rescheduled_from_id: null,
  price: { amount_cents: 8000, currency: 'BRL' },
  frozen: { policy_version_id: null },
  allowed_actions: ['reschedule', 'cancel'],
  policy_consequences: { can_reschedule: true, can_cancel: true, text: 'Cancelamento gratuito até 24 horas antes.' },
};

const series = {
  series_id: SERIES,
  state: 'active',
  rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' },
  occurrences: [{ sequence: 3, planned_start: appt.start_at, state: 'materialized', appointment_id: APPT, alternatives: [], conflict_deadline: null }],
};

test('W15 numa vez de série: pede o alcance, mostra as multas antes e só cancela com ciência (013 US3) com axe AA', async ({ page }) => {
  const bodies: unknown[] = [];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === `GET /v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: [series] } });
    if (key === `POST /v1/series/${SERIES}/occurrences/3/cancel`) {
      const body = req.postDataJSON() as { fees_ack?: boolean };
      bodies.push(body);
      if (!body.fees_ack) {
        return route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'series.fees_ack_required', title: 'Confirme as multas', detail: 'Cancelar estas vezes gera multas de R$ 40,00 pela política de cada agendamento. Confirme para seguir.' }),
        });
      }
      return route.fulfill({ json: { ...series, state: 'ended' } });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto(`/appointments/${APPT}`);
  await expect(page.locator('[data-screen-code="W11"]')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar agendamento' }).click();
  await expect(page.getByTestId('series-scope')).toBeVisible();
  await expect(page.getByLabel('Só esta')).toBeChecked();
  await page.getByLabel('A série inteira').check();
  await page.getByTestId('cancel-panel').getByRole('checkbox').first().check();
  await expectNoA11yViolations(page);
  await page.getByTestId('cancel-panel').getByRole('button').first().click();

  await expect(page.getByTestId('series-fees')).toContainText('R$ 40,00');
  await page.getByLabel('Estou ciente das multas mostradas').check();
  await page.getByTestId('cancel-panel').getByRole('button').first().click();
  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  expect(bodies).toEqual([
    { scope: 'whole_series', fees_ack: false },
    { scope: 'whole_series', fees_ack: true },
  ]);
});

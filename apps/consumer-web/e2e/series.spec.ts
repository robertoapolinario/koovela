import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const SERIES = '01950000-0000-7000-8000-000000000077';

const appt = {
  appointment_id: APPT,
  business_id: BIZ,
  branch_id: BR,
  item_kind: 'service',
  item_id: SV,
  state: 'CONFIRMADO',
  business: { name: 'Salão Ágata', slug: 'salao-agata' },
  branch: { name: 'Unidade Centro', address_full: 'Rua Augusta, 500 - Centro', neighborhood: 'Centro', geo_point: null },
  service_name: 'Corte Feminino',
  professional: { professional_id: PRO, display_name: 'Camila Manicure' },
  start_at: '2030-08-12T13:00:00.000Z',
  end_at: '2030-08-12T13:45:00.000Z',
  timezone: 'America/Sao_Paulo',
  hold_expires_at: null,
  rescheduled_from_id: null,
  price: { amount_cents: 8000, currency: 'BRL' },
  frozen: { policy_version_id: null },
  allowed_actions: ['reschedule', 'cancel', 'add_to_calendar'],
  policy_consequences: { can_reschedule: true, can_cancel: true, text: 'Cancelamento gratuito até o horário agendado.' },
};

const series = {
  series_id: SERIES,
  state: 'active',
  rule: { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' },
  local_time: '10:00',
  timezone: 'America/Sao_Paulo',
  occurrences: [0, 1, 2, 3].map((i) => ({
    sequence: i + 1,
    planned_start: new Date(Date.UTC(2030, 7, 12 + 7 * i, 13)).toISOString(),
    state: i === 3 ? 'in_conflict' : 'materialized',
    appointment_id: i === 3 ? null : APPT,
    alternatives: [],
    conflict_deadline: i === 3 ? new Date(Date.UTC(2030, 8, 1, 13)).toISOString() : null,
  })),
};

test('W11 Repetir cria a série e W16 mostra as próximas vezes com conflito, com axe AA (013 US1)', async ({ page }) => {
  let created: unknown = null;
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === `GET /v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (key === `POST /v1/consumer/appointments/${APPT}/series`) {
      expect(req.headers()['idempotency-key']).toBeTruthy();
      created = req.postDataJSON();
      return route.fulfill({ status: 201, json: series });
    }
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: created ? [series] : [] } });
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`/appointments/${APPT}`);
  await expect(page.locator('[data-screen-code="W11"]')).toBeVisible();
  await page.getByTestId('repeat-open').click();
  await expect(page.getByTestId('repeat-panel')).toBeVisible();
  await page.getByLabel('Frequência').selectOption('every_2_weeks');
  await page.getByLabel('Quantas vezes (2 a 52)').fill('8');
  await expectNoA11yViolations(page);
  await page.getByTestId('repeat-confirm').click();

  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  expect(created).toEqual({ frequency: 'every_2_weeks', ends: 'after_n', after_n: 8, payment_mode: 'on_site' });
  await expect(page.getByText('Série criada.', { exact: false })).toBeVisible();
  await expect(page.getByTestId('series-item')).toContainText('Toda semana, às 10:00');
  await expect(page.getByTestId('series-item')).toContainText('Horário indisponível');
  await expectNoA11yViolations(page);
});

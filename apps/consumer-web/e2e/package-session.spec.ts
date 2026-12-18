import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const ACC = '01950000-0000-7000-8000-0000000000a1';

test('W10 com saldo no estabelecimento: usar a sessão do pacote no lugar do pagamento (spec 012 US8, T057)', async ({ page }) => {
  const draftBodies: Record<string, unknown>[] = [];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (url.pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/consumer/businesses/salao-agata/balances') {
      return route.fulfill({ json: { items: [{ account_id: ACC, balance: 4, reserved: 1, available: 3, expires_at: null }] } });
    }
    if (key === 'GET /v1/public/salao-agata/availability') {
      return route.fulfill({
        json: {
          professionals: [{ professional_id: PRO, display_name: 'Camila Manicure' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        },
      });
    }
    if (key === 'POST /v1/consumer/businesses/salao-agata/appointments' || key === 'POST /v1/public/salao-agata/appointments') {
      draftBodies.push(req.postDataJSON() as Record<string, unknown>);
      return route.fulfill({
        status: 201,
        json: {
          appointment_id: APPT,
          business_id: BIZ,
          branch_id: BR,
          item_kind: 'service',
          item_id: SV,
          state: 'RASCUNHO',
          business: { name: 'Salão Ágata', slug: 'salao-agata' },
          branch: { name: 'Unidade Centro', address_full: null, neighborhood: 'Centro', geo_point: null },
          service_name: 'Corte Feminino',
          professional: { professional_id: PRO, display_name: 'Camila Manicure' },
          start_at: '2026-08-10T14:00:00.000Z',
          end_at: '2026-08-10T14:45:00.000Z',
          timezone: 'America/Sao_Paulo',
          hold_expires_at: new Date(Date.now() + 600_000).toISOString(),
          rescheduled_from_id: null,
          price: { amount_cents: 8000, currency: 'BRL' },
          payment_source: { kind: 'balance', account_id: ACC },
          frozen: { policy_version_id: null },
          allowed_actions: [],
          policy_consequences: { can_reschedule: false, can_cancel: false, text: 'Cancelamento gratuito até o horário agendado.' },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('http://koovela.localhost:4170/salao-agata/agendar');
  await expect(page.locator('[data-screen-code="W10"]')).toBeVisible();
  const source = page.getByTestId('balance-source');
  await expect(source).toBeVisible();
  await expect(source.locator('option')).toHaveText(['Pagar o agendamento', 'Usar sessão do pacote (3 disponíveis)']);
  await source.selectOption(ACC);
  await expectNoA11yViolations(page);

  await page.getByTestId('slot-list').getByRole('button').first().click();
  await expect(page.getByTestId('booking-summary')).toBeVisible();
  await expect(page.getByTestId('draft-package-session')).toHaveText('Pago com uma sessão do seu pacote');
  await expect(page.getByTestId('draft-price')).toHaveCount(0);
  expect(draftBodies).toHaveLength(1);
  expect(draftBodies[0]).toMatchObject({ balance_account_id: ACC });
  await expectNoA11yViolations(page);
});

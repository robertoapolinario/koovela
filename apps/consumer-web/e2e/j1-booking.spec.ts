import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';

async function mockConsumerBookingApis(target: Page | BrowserContext) {
  let state = 'RASCUNHO';
  const baseAppt = () => ({
    appointment_id: APPT,
    business_id: BIZ,
    branch_id: BR,
    item_kind: 'service',
    item_id: SV,
    state,
    business: { name: 'Salão Ágata', slug: 'salao-agata' },
    branch: {
      name: 'Unidade Centro',
      address_full: state === 'CONFIRMADO' ? 'Rua Augusta, 500 - Centro' : null,
      neighborhood: 'Centro',
      geo_point: null,
    },
    service_name: 'Corte Feminino',
    professional: { professional_id: PRO, display_name: 'Camila Manicure' },
    start_at: '2026-08-10T14:00:00.000Z',
    end_at: '2026-08-10T14:45:00.000Z',
    timezone: 'America/Sao_Paulo',
    hold_expires_at: state === 'RASCUNHO' ? new Date(Date.now() + 600_000).toISOString() : null,
    rescheduled_from_id: null,
    price: { amount_cents: 8000, currency: 'BRL' },
    frozen: { policy_version_id: null },
    allowed_actions: state === 'CONFIRMADO' ? ['reschedule', 'cancel', 'add_to_calendar'] : [],
    policy_consequences: {
      can_reschedule: state === 'CONFIRMADO',
      can_cancel: state === 'CONFIRMADO',
      text: 'Cancelamento gratuito até o horário agendado.',
    },
  });

  await target.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (url.pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/public/salao-agata/availability') {
      return route.fulfill({
        json: {
          professionals: [{ professional_id: PRO, display_name: 'Camila Manicure' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        },
      });
    }
    if (key === 'POST /v1/consumer/businesses/salao-agata/appointments' || key === 'POST /v1/public/salao-agata/appointments') {
      state = 'RASCUNHO';
      return route.fulfill({ status: 201, json: baseAppt() });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/confirm`) {
      state = 'CONFIRMADO';
      return route.fulfill({ json: baseAppt() });
    }
    if (key === 'GET /v1/consumer/appointments') {
      return route.fulfill({
        json: {
          items: [
            {
              appointment_id: APPT,
              tenant_id: BIZ,
              item_kind: 'service',
              item_id: SV,
              business_name: 'Salão Ágata',
              business_slug: 'salao-agata',
              branch_name: 'Unidade Centro',
              service_name: 'Corte Feminino',
              professional_id: PRO,
              professional_display_name: 'Camila Manicure',
              start_at: '2026-08-10T14:00:00.000Z',
              timezone: 'America/Sao_Paulo',
              state,
              establishment_unavailable: false,
              allowed_actions: ['reschedule', 'cancel', 'add_to_calendar'],
            },
          ],
          next_cursor: null,
        },
      });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      return route.fulfill({ json: baseAppt() });
    }
    return route.fulfill({ status: 200, json: {} });
  });
}

test('W10, W06 e W11: jornada J1 de reserva, confirmação, endereço pós-confirmação e Meus agendamentos com axe AA', async ({ page }) => {
  await mockConsumerBookingApis(page.context());

  await page.goto('http://koovela.localhost:4170/salao-agata/agendar');
  await expect(page.locator('[data-screen-code="W10"]')).toBeVisible();
  await expect(page.getByTestId('slot-list')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('slot-list').getByRole('button').first().click();
  await expect(page.getByTestId('booking-summary')).toBeVisible();
  await expect(page.getByTestId('hold-countdown')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByLabel('Observação para o atendimento (opcional)').fill('Prefiro água fria');
  await page.getByRole('button', { name: 'Confirmar agendamento' }).click();
  await expect(page.getByTestId('booking-confirmed')).toBeVisible();
  await expect(page.getByTestId('confirmed-address')).toContainText('Rua Augusta, 500');
  await expect(page.getByRole('link', { name: 'Ver detalhes' })).toHaveAttribute('href', `http://app.koovela.localhost:4170/appointments/${APPT}`);
  await expect(page.getByRole('link', { name: 'Adicionar ao calendário' })).toHaveAttribute(
    'href',
    `http://api.koovela.localhost/v1/consumer/appointments/${APPT}/ics`,
  );
  await expectNoA11yViolations(page);

  const appPage = await page.context().newPage();
  await appPage.goto('http://app.koovela.localhost:4170/appointments');
  await expect(appPage.locator('[data-screen-code="W06"]')).toBeVisible();
  await expect(appPage.getByTestId('appointment-card')).toContainText('Corte Feminino');
  await expectNoA11yViolations(appPage);

  await appPage.getByRole('link', { name: 'Ver detalhes' }).click();
  await expect(appPage.locator('[data-screen-code="W11"]')).toBeVisible();
  await expect(appPage.getByTestId('detail-address')).toContainText('Rua Augusta, 500');
  await expectNoA11yViolations(appPage);
});

test('W10 sem sessão redireciona ao W05 (/entrar) e retoma o horário escolhido na volta', async ({ page }) => {
  let authed = false;
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (url.pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/public/salao-agata/availability') {
      return route.fulfill({
        json: {
          professionals: [{ professional_id: PRO, display_name: 'Camila Manicure' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        },
      });
    }
    if (key === 'POST /v1/auth/otp/request') {
      return route.fulfill({ status: 202, json: { challenge_id: APPT, resend_after_seconds: 60 } });
    }
    if (key === 'POST /v1/auth/otp/verify') {
      authed = true;
      return route.fulfill({ json: { session_id: APPT, kind: 'consumer', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z' } });
    }
    if (key === 'POST /v1/consumer/businesses/salao-agata/appointments') {
      if (!authed) {
        return route.fulfill({
          status: 401,
          json: { code: 'platform.unauthorized', detail: 'Envie a credencial de serviço válida.' },
        });
      }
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
          frozen: { policy_version_id: null },
          allowed_actions: [],
          policy_consequences: { can_reschedule: false, can_cancel: false, text: 'Cancelamento gratuito até o horário agendado.' },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('http://koovela.localhost:4170/salao-agata/agendar');
  await page.getByTestId('slot-list').getByRole('button').first().click();

  await expect(page).toHaveURL(/^http:\/\/app\.koovela\.localhost:4170\/entrar\?volta=.*slot%3D/);
  await page.getByLabel('Nome').fill('Roberto');
  await expect(page.getByLabel('Nome')).toHaveValue('Roberto');
  await page.getByLabel('Celular').fill('11999990001');
  await expect(page.getByLabel('Celular')).toHaveValue('(11) 99999-0001');
  await page.getByRole('button', { name: 'Receber código por SMS' }).click();
  await page.getByLabel('Código de 6 dígitos').fill('123456');
  await page.getByRole('button', { name: 'Verificar e continuar' }).click();

  await expect(page).toHaveURL(/^http:\/\/koovela\.localhost:4170\/salao-agata\/agendar/);
  await expect(page.getByTestId('booking-summary')).toBeVisible();
});

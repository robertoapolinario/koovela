import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000095';

const SAMPLE_QR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#000"/></svg>';

function makeAppointment(state: string, overrides: Record<string, unknown> = {}) {
  return {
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
    hold_expires_at: state === 'CONFIRMADO' ? null : new Date(Date.now() + 600_000).toISOString(),
    rescheduled_from_id: null,
    price: { amount_cents: 8000, currency: 'BRL' },
    frozen: { policy_version_id: null },
    allowed_actions: state === 'CONFIRMADO' ? ['reschedule', 'cancel', 'add_to_calendar'] : [],
    policy_consequences: {
      can_reschedule: state === 'CONFIRMADO',
      can_cancel: state === 'CONFIRMADO',
      text: 'Cancelamento gratuito até o horário agendado.',
    },
    ...overrides,
  };
}

test('W10 -> W13 Pix: gera QR Code, copia-e-cola, contagem regressiva e confirma automaticamente sem recarregar (axe AA)', async ({ page }) => {
  let apptState = 'RASCUNHO';
  let pollCount = 0;

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (url.pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/flags') {
      return route.fulfill({
        status: 200,
        json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } },
      });
    }
    if (key === 'GET /v1/public/salao-agata/availability') {
      return route.fulfill({
        json: {
          professionals: [{ professional_id: PRO, display_name: 'Camila Manicure' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        },
      });
    }
    if (key === 'POST /v1/consumer/businesses/salao-agata/appointments') {
      apptState = 'RASCUNHO';
      return route.fulfill({ status: 201, json: makeAppointment(apptState) });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/confirm`) {
      apptState = 'PENDENTE_PAGAMENTO';
      return route.fulfill({ status: 200, json: makeAppointment(apptState) });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      if (apptState === 'PENDENTE_PAGAMENTO') {
        pollCount += 1;
        if (pollCount >= 2) {
          apptState = 'CONFIRMADO';
        }
      }
      return route.fulfill({ status: 200, json: makeAppointment(apptState) });
    }
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/payments`) {
      expect(req.headers()['idempotency-key']).toBeTruthy();
      return route.fulfill({
        status: 201,
        json: {
          payment_id: '01950000-0000-7000-8000-000000000501',
          state: 'pending',
          method: 'pix',
          amount: { amount_cents: 8000, currency: 'BRL' },
          pix: {
            qr_code_svg: SAMPLE_QR_SVG,
            copy_paste: '00020126580014br.gov.bcb.pix0136koovela-pix-test-code',
            expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('http://koovela.localhost:4170/salao-agata/agendar');
  await page.getByTestId('slot-list').getByRole('button').first().click();
  await expect(page.getByTestId('booking-summary')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar agendamento' }).click();

  await expect(page.locator('[data-screen-code="W13"]')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('generate-pix-btn').click();
  await expect(page.getByTestId('pix-details')).toBeVisible();
  await expect(page.getByTestId('pix-qr-image')).toBeVisible();
  await expect(page.getByTestId('pix-copy-paste')).toHaveValue('00020126580014br.gov.bcb.pix0136koovela-pix-test-code');
  await expect(page.getByTestId('pix-countdown')).toBeVisible();
  await page.getByTestId('pix-copy-btn').click();
  await expect(page.getByTestId('pix-copied-notice')).toBeVisible();
  await expectNoA11yViolations(page);

  // Confirmação automática via polling sem recarregar a página (REQ-PAG-022).
  await expect(page.getByTestId('payment-confirmed')).toBeVisible({ timeout: 8000 });
  await expectNoA11yViolations(page);
});

test('W13 Cartão: envia apenas card_token (zero PAN/CVV), exibe aviso de cartão vencido e passa axe AA', async ({ page }) => {
  let capturedBodyText = '';
  const capturedPayloads: Record<string, unknown>[] = [];

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/flags') {
      return route.fulfill({
        status: 200,
        json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } },
      });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      return route.fulfill({ status: 200, json: makeAppointment('PENDENTE_PAGAMENTO') });
    }
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({
        status: 200,
        json: {
          cards: [
            {
              card_id: '01950000-0000-7000-8000-000000000601',
              brand: 'Visa',
              last4: '1111',
              exp_month: 1,
              exp_year: 2022,
              is_expired: true,
              consent_purchase_at: '2025-01-01T00:00:00.000Z',
              consent_fee_at: null,
              consent_recurring_at: null,
            },
          ],
        },
      });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/payments`) {
      capturedBodyText = req.postData() ?? '';
      capturedPayloads.push(JSON.parse(capturedBodyText) as Record<string, unknown>);
      return route.fulfill({
        status: 201,
        json: {
          payment_id: '01950000-0000-7000-8000-000000000502',
          state: 'approved',
          method: 'card',
          amount: { amount_cents: 8000, currency: 'BRL' },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`http://koovela.localhost:4170/salao-agata/agendar/pagamento?appointment_id=${APPT}`);
  await expect(page.locator('[data-screen-code="W13"]')).toBeVisible();

  await page.getByTestId('tab-card').click();
  await expect(page.getByTestId('card-expired-badge')).toBeVisible();
  await expect(page.getByTestId('card-expired-warning')).toBeVisible();
  await expect(page.locator('input[name="saved_card_choice"][value="01950000-0000-7000-8000-000000000601"]')).toBeDisabled();

  await page.getByLabel('Número do cartão').fill('4111 1111 1111 4242');
  await page.getByLabel('Nome impresso no cartão').fill('Maria Silva');
  await page.getByLabel('Validade (MM/AA)').fill('12/30');
  await page.getByLabel('Código de segurança (CVV)').fill('737');
  await page.getByTestId('consent-save-card').check();
  await page.getByTestId('consent-fee-on-saved-card').check();
  await expectNoA11yViolations(page);

  await page.getByTestId('pay-card-btn').click();
  await expect(page.getByTestId('payment-confirmed')).toBeVisible();

  // Garantia PCI (REQ-PAG-003): apenas card_token enviado, zero PAN/CVV no payload.
  const capturedPayload = capturedPayloads[0] ?? null;
  expect(capturedPayload).not.toBeNull();
  expect(capturedPayload?.method).toBe('card');
  expect(String(capturedPayload?.card_token)).toMatch(/^tok_fake_visa_4242_/);
  expect(capturedPayload).not.toHaveProperty('card_number');
  expect(capturedPayload).not.toHaveProperty('pan');
  expect(capturedPayload).not.toHaveProperty('cvv');
  expect(capturedPayload).not.toHaveProperty('security_code');
  expect(capturedBodyText).not.toContain('4111111111114242');
  expect(capturedBodyText).not.toContain('737');
});

test('W13 trata 429 (limite de tentativas), 503/kill-switch com fallback presencial e vertical de saúde (axe AA)', async ({ page }) => {
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/flags') {
      return route.fulfill({
        status: 200,
        json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } },
      });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      return route.fulfill({ status: 200, json: makeAppointment('PENDENTE_PAGAMENTO') });
    }
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/payments`) {
      return route.fulfill({
        status: 429,
        json: { code: 'payments.card_attempts_limited', detail: 'Limite atingido.' },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`http://koovela.localhost:4170/salao-agata/agendar/pagamento?appointment_id=${APPT}`);
  await page.getByTestId('tab-card').click();
  await page.getByLabel('Número do cartão').fill('4111 1111 1111 4242');
  await page.getByLabel('Nome impresso no cartão').fill('Maria Silva');
  await page.getByLabel('Validade (MM/AA)').fill('12/30');
  await page.getByLabel('Código de segurança (CVV)').fill('737');
  await page.getByTestId('pay-card-btn').click();

  await expect(page.getByTestId('error-card-attempts-limited')).toBeVisible();
  await expectNoA11yViolations(page);

  // Kill-switch desligado → exibe indisponibilidade + fallback presencial.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/flags') {
      return route.fulfill({
        status: 200,
        json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': false } },
      });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      return route.fulfill({ status: 200, json: makeAppointment('PENDENTE_PAGAMENTO') });
    }
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/confirm`) {
      return route.fulfill({ status: 200, json: makeAppointment('CONFIRMADO') });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`http://koovela.localhost:4170/salao-agata/agendar/pagamento?appointment_id=${APPT}`);
  await expect(page.getByTestId('psp-unavailable')).toContainText('Pagamento indisponível no momento');
  await expect(page.getByTestId('on-site-fallback-btn')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('on-site-fallback-btn').click();
  await expect(page.getByTestId('payment-confirmed')).toBeVisible();

  // Vertical de saúde (clinica-sorriso, price_display === 'never'): exibe apenas taxa fixa de reserva (REQ-PAG-046).
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/flags') {
      return route.fulfill({
        status: 200,
        json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } },
      });
    }
    if (key === `GET /v1/consumer/appointments/${APPT}`) {
      return route.fulfill({
        status: 200,
        json: makeAppointment('PENDENTE_PAGAMENTO', {
          business: { name: 'Clínica Sorriso', slug: 'clinica-sorriso' },
          service_name: 'Avaliação odontológica',
          price: null,
        }),
      });
    }
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`http://koovela.localhost:4170/clinica-sorriso/agendar/pagamento?appointment_id=${APPT}`);
  await expect(page.getByTestId('health-booking-fee')).toContainText('Taxa de reserva');
  await expect(page.getByTestId('health-booking-fee')).toContainText('25,00');
  await expect(page.getByTestId('checkout-amount')).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('W20-pagamentos lista cartões salvos, exibe aviso de vencimento e remove cartão com axe AA', async ({ page }) => {
  let cards = [
    {
      card_id: '01950000-0000-7000-8000-000000000701',
      brand: 'Visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      is_expired: false,
      consent_purchase_at: '2026-01-01T00:00:00.000Z',
      consent_fee_at: '2026-01-01T00:00:00.000Z',
      consent_recurring_at: null,
    },
    {
      card_id: '01950000-0000-7000-8000-000000000702',
      brand: 'Mastercard',
      last4: '9999',
      exp_month: 1,
      exp_year: 2022,
      is_expired: true,
      consent_purchase_at: '2025-01-01T00:00:00.000Z',
      consent_fee_at: null,
      consent_recurring_at: null,
    },
  ];

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards } });
    }
    if (req.method() === 'DELETE' && url.pathname.startsWith('/v1/consumer/cards/')) {
      const id = url.pathname.split('/').pop();
      cards = cards.filter((c) => c.card_id !== id);
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('http://app.koovela.localhost:4170/perfil/pagamentos');
  await expect(page.locator('[data-screen-code="W20-pagamentos"]')).toBeVisible();
  await expect(page.getByTestId('saved-card-item')).toHaveCount(2);
  await expect(page.getByTestId('saved-card-expired-badge')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('remove-card-01950000-0000-7000-8000-000000000702').click();
  await expect(page.getByTestId('saved-card-item')).toHaveCount(1);
  await expect(page.getByTestId('saved-cards-notice')).toBeVisible();
  await expectNoA11yViolations(page);
});

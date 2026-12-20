import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const REQ_ID = 'req_000001_0000001_0000001';
const APPT_ID = '01950000-0000-7000-8000-000000000095';
const SAMPLE_QR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#000"/></svg>';

test('pagamento-pedido Pix gera QR Code, copia-e-cola e confirma por polling (axe AA)', async ({ page }) => {
  let state: 'pending' | 'paid' = 'pending';
  let polls = 0;

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `GET /v1/consumer/payment-requests/${REQ_ID}`) {
      polls += 1;
      if (polls >= 3) state = 'paid';
      return route.fulfill({
        status: 200,
        json: {
          request_id: REQ_ID,
          appointment_id: APPT_ID,
          kind: 'remainder',
          state,
          amount: { amount_cents: 6500, currency: 'BRL' },
          pay_path: `/pagamento-pedido/${REQ_ID}`,
        },
      });
    }
    if (key === `POST /v1/consumer/payment-requests/${REQ_ID}/payments`) {
      expect(req.headers()['idempotency-key']).toBeTruthy();
      return route.fulfill({
        status: 201,
        json: {
          request_id: REQ_ID,
          payment_id: 'pay_prq_1',
          state: 'pending',
          method: 'pix',
          amount: { amount_cents: 6500, currency: 'BRL' },
          pix: {
            qr_code_svg: SAMPLE_QR_SVG,
            copy_paste: '000201pix-web-request-code',
            expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
          },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`/pagamento-pedido/${REQ_ID}`);
  await expect(page.getByTestId('screen-payment-request')).toBeVisible();
  await expect(page.getByTestId('payment-request-amount')).toContainText('65,00');
  await expectNoA11yViolations(page);

  await page.getByTestId('prq-generate-pix-btn').click();
  await expect(page.getByTestId('prq-pix-details')).toBeVisible();
  await expect(page.getByTestId('prq-pix-copy-paste')).toHaveValue('000201pix-web-request-code');
  await expect(page.getByTestId('prq-pix-countdown')).toBeVisible();
  await expectNoA11yViolations(page);

  await expect(page.getByTestId('payment-request-paid')).toBeVisible({ timeout: 8000 });
  await expectNoA11yViolations(page);
});

test('pagamento-pedido Cartão envia apenas card_token (zero PAN/CVV) e trata 404/cancelled (axe AA)', async ({ page }) => {
  let rawBody = '';

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `GET /v1/consumer/payment-requests/${REQ_ID}`) {
      return route.fulfill({
        status: 200,
        json: {
          request_id: REQ_ID,
          appointment_id: APPT_ID,
          kind: 'difference',
          state: 'pending',
          amount: { amount_cents: 4000, currency: 'BRL' },
          pay_path: `/pagamento-pedido/${REQ_ID}`,
        },
      });
    }
    if (key === `POST /v1/consumer/payment-requests/${REQ_ID}/payments`) {
      rawBody = req.postData() ?? '';
      return route.fulfill({
        status: 201,
        json: {
          request_id: REQ_ID,
          payment_id: 'pay_prq_2',
          state: 'approved',
          method: 'card',
          amount: { amount_cents: 4000, currency: 'BRL' },
        },
      });
    }
    if (key === 'GET /v1/consumer/payment-requests/req_missing') {
      return route.fulfill({ status: 404, json: { code: 'payments.not_found' } });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`/pagamento-pedido/${REQ_ID}`);
  await page.getByTestId('prq-tab-card').click();
  await page.getByLabel('Número do cartão').fill('4111 1111 1111 4242');
  await page.getByLabel('Nome impresso no cartão').fill('Maria Silva');
  await page.getByLabel('Validade (MM/AA)').fill('12/30');
  await page.getByLabel('Código de segurança (CVV)').fill('737');
  await expectNoA11yViolations(page);

  await page.getByTestId('prq-pay-card-btn').click();
  await expect(page.getByTestId('payment-request-paid')).toBeVisible();

  const payload = JSON.parse(rawBody) as Record<string, unknown>;
  expect(payload.method).toBe('card');
  expect(String(payload.card_token)).toMatch(/^tok_fake_visa_4242_/);
  expect(rawBody).not.toContain('4111111111114242');
  expect(rawBody).not.toContain('737');

  await page.goto('/pagamento-pedido/req_missing');
  await expect(page.getByRole('alert')).toContainText('não encontrado');
  await expectNoA11yViolations(page);
});

test('pagamento-pedido rotaciona Idempotency-Key e limpa estado ao trocar requestId', async ({ page }) => {
  const REQ_2 = 'req_000002_0000002_0000002';
  const keys: string[] = [];

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ status: 200, json: { cards: [] } });
    }
    if (key === `GET /v1/consumer/payment-requests/${REQ_ID}` || key === `GET /v1/consumer/payment-requests/${REQ_2}`) {
      const id = url.pathname.split('/').pop()!;
      return route.fulfill({
        status: 200,
        json: {
          request_id: id,
          appointment_id: APPT_ID,
          kind: 'remainder',
          state: 'pending',
          amount: { amount_cents: id === REQ_2 ? 9500 : 6500, currency: 'BRL' },
          pay_path: `/pagamento-pedido/${id}`,
        },
      });
    }
    if (req.method() === 'POST' && url.pathname.startsWith('/v1/consumer/payment-requests/')) {
      const id = url.pathname.split('/')[4]!;
      keys.push(req.headers()['idempotency-key'] ?? '');
      return route.fulfill({
        status: 201,
        json: {
          request_id: id,
          payment_id: `pay_${id}`,
          state: 'pending',
          method: 'pix',
          amount: { amount_cents: id === REQ_2 ? 9500 : 6500, currency: 'BRL' },
          pix: {
            qr_code_svg: SAMPLE_QR_SVG,
            copy_paste: `pix-${id}`,
            expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
          },
        },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto(`/pagamento-pedido/${REQ_ID}`);
  await expect(page.getByTestId('payment-request-amount')).toContainText('65,00');
  await page.getByTestId('prq-generate-pix-btn').click();
  await expect(page.getByTestId('prq-pix-copy-paste')).toHaveValue(`pix-${REQ_ID}`);

  // Navegação client-side (mesma instância de componente) para outro requestId.
  await page.evaluate((nextPath) => {
    window.history.pushState({}, '', nextPath);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/pagamento-pedido/${REQ_2}`);
  await expect(page.getByTestId('payment-request-amount')).toContainText('95,00');
  await expect(page.getByTestId('prq-pix-details')).toHaveCount(0);

  await page.getByTestId('prq-generate-pix-btn').click();
  await expect(page.getByTestId('prq-pix-copy-paste')).toHaveValue(`pix-${REQ_2}`);

  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBeTruthy();
  expect(keys[0]).not.toBe(keys[1]);
});

test('W23 revoga consentimento recorrente apenas em cartões com recorrência ativa (axe AA)', async ({ page }) => {
  let revokeCalled = false;

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({
        status: 200,
        json: {
          cards: [
            {
              card_id: 'crd_rec_1',
              brand: 'Visa',
              last4: '4242',
              exp_month: 12,
              exp_year: 2030,
              is_expired: false,
              consent_purchase_at: '2026-01-01T00:00:00.000Z',
              consent_fee_at: null,
              consent_recurring_at: '2026-01-05T00:00:00.000Z',
            },
            {
              card_id: 'crd_plain_2',
              brand: 'Mastercard',
              last4: '5555',
              exp_month: 12,
              exp_year: 2030,
              is_expired: false,
              consent_purchase_at: '2026-01-01T00:00:00.000Z',
              consent_fee_at: null,
              consent_recurring_at: null,
            },
          ],
        },
      });
    }
    if (key === 'POST /v1/consumer/cards/crd_rec_1/revoke-recurring-consent') {
      revokeCalled = true;
      return route.fulfill({
        status: 200,
        json: { card_id: 'crd_rec_1', consent: 'recurring', revoked: true },
      });
    }
    return route.fulfill({ status: 200, json: {} });
  });

  await page.goto('/perfil/pagamentos');
  await expect(page.locator('[data-screen-code="W23"]')).toBeVisible();
  await expect(page.getByTestId('revoke-recurring-crd_rec_1')).toBeVisible();
  await expect(page.getByTestId('revoke-recurring-crd_plain_2')).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.getByTestId('revoke-recurring-crd_rec_1').click();
  expect(revokeCalled).toBe(true);
  await expect(page.getByTestId('saved-cards-notice')).toContainText('revogado');
  await expect(page.getByTestId('revoke-recurring-crd_rec_1')).toHaveCount(0);
  await expectNoA11yViolations(page);
});

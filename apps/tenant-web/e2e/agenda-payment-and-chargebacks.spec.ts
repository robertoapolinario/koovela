import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const APPT_ID = '01950000-0000-7000-8000-000000000099';
const PAYMENT_ID = 'pay_000001_0000001_0000001';
const REQUEST_ID = 'req_000001_0000001_0000001';

test('KD8 registra pagamento no local, anula e cria pedido pelo app via SDK (axe AA)', async ({ page }) => {
  let voidCalled = false;

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === `/v1/tenant/appointments/${APPT_ID}/on-site-payments` && req.method() === 'POST') {
      expect(req.headers()['idempotency-key']).toBeTruthy();
      return route.fulfill({
        status: 201,
        json: {
          payment_id: PAYMENT_ID,
          appointment_id: APPT_ID,
          state: 'approved',
          method: 'on_site_pix',
          amount: { amount_cents: 10000, currency: 'BRL' },
          origin: 'off_platform',
        },
      });
    }
    if (pathname === `/v1/tenant/payments/${PAYMENT_ID}/void` && req.method() === 'POST') {
      voidCalled = true;
      return route.fulfill({
        status: 200,
        json: {
          payment_id: PAYMENT_ID,
          voided_at: '2026-12-20T12:00:00.000Z',
          voided_by: 'staff-1',
        },
      });
    }
    if (pathname === '/v1/tenant/payment-requests' && req.method() === 'POST') {
      return route.fulfill({
        status: 201,
        json: {
          request_id: REQUEST_ID,
          appointment_id: APPT_ID,
          kind: 'remainder',
          state: 'pending',
          amount: { amount_cents: 10000, currency: 'BRL' },
          pay_path: `/pagamento-pedido/${REQUEST_ID}`,
        },
      });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-20T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto(`/pro/agenda/payment?appointment_id=${APPT_ID}`);
  await expect(page.locator('[data-screen-code="KD8"]')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Pix direto' }).click();
  await page.getByRole('button', { name: 'Registrar pagamento no local' }).click();
  await expect(page.getByTestId('kd8-status')).toContainText('Pix direto');

  await page.getByTestId('kd8-void-btn').click();
  expect(voidCalled).toBe(true);
  await expect(page.getByTestId('kd8-status')).toContainText(PAYMENT_ID);

  await page.getByRole('button', { name: 'Cobrar restante pelo app' }).click();
  await expect(page.getByTestId('kd8-request-link')).toContainText(`/pagamento-pedido/${REQUEST_ID}`);
  await expectNoA11yViolations(page);
});

test('P21 exibe seção de chargebacks carregada pela API (axe AA)', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/flags') {
      return route.fulfill({ json: { version: 'v1', flags: { 'payments.enabled': true } } });
    }
    if (pathname === '/v1/tenant/support-sessions/active') {
      return route.fulfill({ json: { session: null } });
    }
    if (pathname === '/v1/tenant/businesses') {
      return route.fulfill({ json: { items: [] } });
    }
    if (pathname === '/v1/tenant/terms') {
      return route.fulfill({ json: { items: [] } });
    }
    if (pathname === '/v1/tenant/finance/summary') {
      return route.fulfill({
        json: {
          from: '2026-12-01',
          to: '2026-12-31',
          totals: {
            received_cents: 0,
            to_receive_cents: 0,
            psp_fees_cents: 0,
            koovela_fees_cents: 0,
            refunds_cents: 0,
            chargebacks_cents: 8000,
            payments: 0,
          },
          by_method: [],
          by_branch: [],
          payments: [],
          truncated: false,
        },
      });
    }
    if (pathname === '/v1/tenant/chargebacks') {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'chb_e2e_1',
              payment_id: PAYMENT_ID,
              state: 'opened',
              amount_cents: 8000,
              psp_chargeback_ref: 'psp_cb_1',
              reason_code: 'fraud',
              due_at: '2026-12-30T12:00:00.000Z',
              evidence: null,
              created_at: '2026-12-20T12:00:00.000Z',
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-20T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto('/finance');
  await expect(page.locator('[data-screen-code="P21"]')).toBeVisible();
  await expect(page.getByTestId('finance-chargebacks')).toContainText(PAYMENT_ID);
  await expect(page.getByTestId('finance-chargebacks')).toContainText('Em aberto');
  await expectNoA11yViolations(page);
});

test('P21 exibe erro de chargebacks quando a API falha com 500 ou rede (axe AA)', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/flags') {
      return route.fulfill({ json: { version: 'v1', flags: { 'payments.enabled': true } } });
    }
    if (pathname === '/v1/tenant/support-sessions/active') {
      return route.fulfill({ json: { session: null } });
    }
    if (pathname === '/v1/tenant/businesses') {
      return route.fulfill({ json: { items: [] } });
    }
    if (pathname === '/v1/tenant/terms') {
      return route.fulfill({ json: { items: [] } });
    }
    if (pathname === '/v1/tenant/finance/summary') {
      return route.fulfill({
        json: {
          from: '2026-12-01',
          to: '2026-12-31',
          totals: {
            received_cents: 0,
            to_receive_cents: 0,
            psp_fees_cents: 0,
            koovela_fees_cents: 0,
            refunds_cents: 0,
            chargebacks_cents: 0,
            payments: 0,
          },
          by_method: [],
          by_branch: [],
          payments: [],
          truncated: false,
        },
      });
    }
    if (pathname === '/v1/tenant/chargebacks') {
      return route.abort('failed');
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-20T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto('/finance');
  await expect(page.locator('[data-screen-code="P21"]')).toBeVisible();
  await expect(page.getByTestId('finance-chargebacks').getByRole('alert')).toContainText(
    'Não foi possível carregar os chargebacks.',
  );
  await expectNoA11yViolations(page);
});

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * Spec 012 US6 — G08 (Figma 18:1040): gating por flag `payments.enabled`, estorno manual
 * com step-up MFA preservando `Idempotency-Key`, listagem/filtro de chargebacks e axe AA.
 */
const ADMIN_ID = '0190f0a1-0000-7000-8000-0000000000d1';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const PAYMENT_ID = 'pmt_000001_0000001_0000001';
const REFUND_ID = 'ref_000001_0000001_0000001';

interface MockState {
  refundRequests: Array<{
    url: string;
    idempotencyKey: string | undefined;
    body: Record<string, unknown>;
  }>;
  stepUps: unknown[];
  chargebackQueries: URLSearchParams[];
}

async function mockAdminApi(
  page: Page,
  opts: {
    readonly paymentsEnabled: boolean;
    readonly requireStepUp?: boolean;
    readonly payoutDebtCreated?: boolean;
  },
): Promise<MockState> {
  const state: MockState = {
    refundRequests: [],
    stepUps: [],
    chargebackQueries: [],
  };
  let stepUpDone = !opts.requireStepUp;

  const allChargebacks = [
    {
      id: 'chb_000001_0000001_0000001',
      payment_id: PAYMENT_ID,
      state: 'opened',
      amount_cents: 10000,
      psp_chargeback_ref: 'psp_cb_open_1',
      reason_code: 'fraudulent',
      due_at: '2026-12-24T23:59:59.000Z',
      evidence: { appointment_id: 'apt_000001_0000001_0000001', checkin_at: '2026-12-15T14:00:00.000Z' },
      created_at: '2026-12-17T12:00:00.000Z',
    },
    {
      id: 'chb_000002_0000001_0000001',
      payment_id: 'pmt_000002_0000001_0000001',
      state: 'won',
      amount_cents: 5000,
      psp_chargeback_ref: 'psp_cb_won_1',
      reason_code: 'product_not_received',
      due_at: null,
      evidence: null,
      created_at: '2026-12-16T10:00:00.000Z',
    },
  ];

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();

    if (url.pathname === '/v1/admin/me') {
      return route.fulfill({
        json: {
          account_id: ADMIN_ID,
          display_name: 'Carla Financeiro',
          email: 'fin@exemplo.test',
          profile: 'finance_ops',
          support_level: null,
          state: 'active',
          mfa_enrolled: true,
        },
      });
    }

    if (url.pathname === '/v1/flags') {
      return route.fulfill({
        json: { flags: { 'payments.enabled': opts.paymentsEnabled } },
      });
    }

    if (method === 'POST' && /^\/v1\/admin\/payments\/[^/]+\/refunds$/.test(url.pathname)) {
      const headers = req.headers();
      state.refundRequests.push({
        url: `${url.pathname}${url.search}`,
        idempotencyKey: headers['idempotency-key'],
        body: req.postDataJSON() as Record<string, unknown>,
      });

      if (!stepUpDone) {
        return route.fulfill({
          status: 403,
          contentType: 'application/problem+json',
          json: {
            type: 'https://api.koovela.com/problems/step-up-required',
            title: 'Confirme que é você',
            status: 403,
            detail: 'Esta ação pede uma autenticação recente.',
            code: 'identity.step_up_required',
            request_id: ADMIN_ID,
          },
        });
      }

      return route.fulfill({
        status: 201,
        json: {
          refund_id: REFUND_ID,
          payment_id: PAYMENT_ID,
          state: 'settled',
          amount: { amount_cents: 5000, currency: 'BRL' },
          reason: 'Estorno operacional aprovado pela gestão',
          psp_refund_ref: 'fake_ref_001',
          reversed_parts: [
            {
              party: 'business',
              payee_id: 'pay_biz001_0000001_0000001',
              amount_cents: 3500,
              status: 'settled',
            },
            {
              party: 'professional',
              payee_id: null,
              amount_cents: 1500,
              status: 'pending_professional',
            },
          ],
          payout_debt_created: Boolean(opts.payoutDebtCreated),
          already_refunded: false,
        },
      });
    }

    if (method === 'POST' && url.pathname === '/v1/auth/step-up') {
      state.stepUps.push(req.postDataJSON());
      stepUpDone = true;
      return route.fulfill({
        json: {
          session_id: ADMIN_ID,
          kind: 'platform_admin',
          expires_in: 300,
          access_expires_at: '2026-12-17T12:05:00.000Z',
        },
      });
    }

    if (method === 'GET' && url.pathname === '/v1/admin/payments/chargebacks') {
      state.chargebackQueries.push(url.searchParams);
      const filterState = url.searchParams.get('state');
      const items = filterState
        ? allChargebacks.filter((c) => c.state === filterState)
        : allChargebacks;
      return route.fulfill({ json: { items } });
    }

    return route.fulfill({
      json: {
        status: 'ok',
        version: 'e2e',
        checked_at: '2026-12-17T12:00:00.000Z',
        checks: [],
      },
    });
  });

  return state;
}

test('G08: bloqueia formulário e painel quando flag payments.enabled está desligada + axe AA', async ({
  page,
}) => {
  await mockAdminApi(page, { paymentsEnabled: false });
  await page.goto('/antifraud');

  await expect(page.locator('[data-screen-code="G08"]')).toBeVisible();
  await expect(page.getByTestId('payments-disabled-alert')).toBeVisible();
  await expect(page.getByTestId('admin-refund-form')).toHaveCount(0);
  await expect(page.getByTestId('chargebacks-section')).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('G08: estorno manual com step-up MFA preserva Idempotency-Key e exibe débito de repasse + axe AA', async ({
  page,
}) => {
  const state = await mockAdminApi(page, {
    paymentsEnabled: true,
    requireStepUp: true,
    payoutDebtCreated: true,
  });

  await page.goto('/antifraud');
  await expect(page.locator('[data-screen-code="G08"]')).toBeVisible();
  await expect(page.getByTestId('admin-refund-form')).toBeVisible();

  await page.locator('input[name="refund_tenant_id"]').fill(TENANT_ID);
  await page.locator('input[name="payment_id"]').fill(PAYMENT_ID);
  await page.locator('input[name="amount_brl"]').fill('50,00');
  await page.locator('textarea[name="reason"]').fill('Estorno operacional aprovado pela gestão');
  await expectNoA11yViolations(page);

  await page.getByTestId('refund-submit-btn').click();
  await expect(page.getByTestId('refund-step-up')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('otp').fill('123456');
  await page.getByTestId('refund-submit-btn').click();

  const success = page.getByTestId('refund-success');
  await expect(success).toBeVisible();
  await expect(success).toContainText(REFUND_ID);
  await expect(success).toContainText('débito de repasse');
  await expect(success).toContainText('pending_professional');

  expect(state.stepUps).toEqual([{ method: 'totp', code: '123456' }]);
  expect(state.refundRequests).toHaveLength(2);
  expect(state.refundRequests[0]!.url).toBe(
    `/v1/admin/payments/${PAYMENT_ID}/refunds?tenant_id=${TENANT_ID}`,
  );
  expect(state.refundRequests[0]!.idempotencyKey).toBeTruthy();
  expect(state.refundRequests[1]!.idempotencyKey).toBe(state.refundRequests[0]!.idempotencyKey);
  expect(state.refundRequests[1]!.body).toEqual({
    amount: { amount_cents: 5000, currency: 'BRL' },
    reason: 'Estorno operacional aprovado pela gestão',
  });

  await expectNoA11yViolations(page);
});

test('G08: consulta e filtra chargebacks por tenant e situação + axe AA', async ({ page }) => {
  const state = await mockAdminApi(page, { paymentsEnabled: true });
  await page.goto('/antifraud');

  await expect(page.getByTestId('chargebacks-section')).toBeVisible();
  await page.locator('input[name="chargebacks_tenant_id"]').fill(TENANT_ID);
  await page.getByTestId('load-chargebacks-btn').click();

  await expect(page.getByTestId('chargebacks-table')).toBeVisible();
  await expect(page.getByTestId('chargeback-row')).toHaveCount(2);
  expect(state.chargebackQueries[0]?.get('tenant_id')).toBe(TENANT_ID);
  expect(state.chargebackQueries[0]?.get('state')).toBeNull();
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Aberto', exact: true }).click();
  await expect(page.getByTestId('chargeback-row')).toHaveCount(1);
  await expect(page.getByTestId('chargeback-row').first()).toContainText('fraudulent');
  expect(state.chargebackQueries.at(-1)?.get('state')).toBe('opened');
  await expectNoA11yViolations(page);
});

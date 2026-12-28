import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** W14 e W16 · Repetir a partir da confirmação e trocar a forma de pagamento (013, T048; REQ-SER-004/044). API simulada. */
const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const SERIES = '01950000-0000-7000-8000-000000000079';
const OLD = '01950000-0000-7000-8000-0000000000a1';
const NEW = '01950000-0000-7000-8000-0000000000a2';
const EXPIRED = '01950000-0000-7000-8000-0000000000a3';

const balance = (account_id: string, package_name: string, available: number, expires_at = '2031-01-01T00:00:00.000Z') => ({
  account_id,
  balance: available,
  reserved: 0,
  available,
  package_name,
  expires_at,
});
const balances = { items: [balance(OLD, 'Fisioterapia 5', 0), balance(NEW, 'Fisioterapia 10', 10), balance(EXPIRED, 'Pacote vencido', 4, '2020-01-01T00:00:00.000Z')] };
const card = (card_id: string, last4: string, consent_recurring_at: string | null) => ({ card_id, brand: 'Visa', last4, exp_month: 12, exp_year: 2032, is_expired: false, consent_recurring_at });

const appt = {
  appointment_id: APPT,
  business_id: BIZ,
  branch_id: BR,
  item_kind: 'service',
  item_id: SV,
  state: 'CONFIRMADO',
  business: { name: 'Salão Ágata', slug: 'salao-agata' },
  branch: { name: 'Unidade Centro', address_full: 'Rua Augusta, 500 - Centro', neighborhood: 'Centro', geo_point: null },
  service_name: 'Fisioterapia',
  professional: { professional_id: PRO, display_name: 'Paulo Nunes' },
  start_at: '2030-08-12T13:00:00.000Z',
  end_at: '2030-08-12T13:45:00.000Z',
  timezone: 'America/Sao_Paulo',
  hold_expires_at: null,
  rescheduled_from_id: null,
  price: { amount_cents: 12_000, currency: 'BRL' },
  frozen: { policy_version_id: null },
  allowed_actions: ['add_to_calendar'],
  policy_consequences: { can_reschedule: false, can_cancel: false, text: 'Cancelamento gratuito até o horário agendado.' },
};

const series = (state: string, rule: Record<string, unknown>) => ({
  series_id: SERIES,
  state,
  rule: { frequency: 'weekly', ends: 'after_n', after_n: 10, ...rule },
  local_time: '18:30',
  timezone: 'America/Sao_Paulo',
  occurrences: [1, 2, 3, 4].map((n) => ({ sequence: n, planned_start: `2026-01-0${n}T13:00:00.000Z`, state: 'materialized', appointment_id: APPT, alternatives: [], conflict_deadline: null })),
  display: { business_name: 'Salão Ágata', business_slug: 'salao-agata', service_name: 'Fisioterapia', professional_name: 'Paulo Nunes', deposit: { amount_cents: 3600, currency: 'BRL' } },
});

test('W16: com o pacote no fim, mostra o progresso e troca para o sinal em cada vez só com a autorização, com axe AA', async ({ page }) => {
  const sent: unknown[] = [];
  let refuse = true;
  let current = series('awaiting_payment', { payment_mode: 'package', package_account_id: OLD });
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: [current] } });
    if (key === 'GET /v1/consumer/businesses/salao-agata/balances') return route.fulfill({ json: balances });
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ json: { cards: [card('c1', '1111', null), card('c2', '2222', '2026-01-01T00:00:00.000Z'), card('c3', '4417', '2026-02-01T00:00:00.000Z')] } });
    }
    if (key === `POST /v1/series/${SERIES}/change-payment`) {
      sent.push(req.postDataJSON());
      if (refuse) {
        refuse = false;
        return route.fulfill({ status: 409, contentType: 'application/problem+json', body: JSON.stringify({ code: 'payments.balance_wrong_branch', detail: 'Pacote de outra filial.' }) });
      }
      current = series('active', { payment_mode: 'deposit_per_occurrence' });
      return route.fulfill({ json: current });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto('/series');
  const item = page.getByTestId('series-item');
  await expect(item).toContainText('Fisioterapia · Salão Ágata');
  await expect(item).toContainText('Paulo Nunes · Toda semana, às 18:30');
  await expect(page.getByTestId('series-progress')).toContainText('4 de 10 sessões');
  await expect(page.getByTestId('series-progress')).toContainText('Pacote sem sessões');
  await expect(item).toContainText('Seu pacote acabou');
  const form = page.getByTestId('series-payment-form');
  await expect(form).toContainText('Fisioterapia 10: 10 sessões restantes');
  await expect(form).toContainText(/R\$\s36,00 no Visa •••• 4417 por vez/);
  await expect(form.getByRole('radio')).toHaveCount(3);
  await expectNoA11yViolations(page);

  const save = page.getByTestId('series-payment-save');
  await expect(save).toBeDisabled();
  await form.getByRole('radio', { name: /Outro pacote/ }).check();
  await save.click();
  await expect(page.getByText('Pacote de outra filial.')).toBeVisible();
  await expect(form).toBeVisible();

  await form.getByRole('radio', { name: /Sinal em cada vez/ }).check();
  await expect(save).toBeDisabled();
  await form.getByLabel('Autorizo cobrar o sinal neste cartão a cada nova vez da série').check();
  await expectNoA11yViolations(page);
  await save.click();
  await expect(page.getByText('Forma de pagamento salva.')).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(sent).toEqual([
    { payment_mode: 'package', package_account_id: NEW },
    { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true },
  ]);

  await page.getByTestId('series-payment-open').click();
  await expect(form).toBeVisible();
  await page.getByRole('button', { name: 'Agora não' }).click();
  await expect(form).toHaveCount(0);
});

test('W14: a confirmação leva a "Repetir", que aceita o pacote de sessões, com axe AA', async ({ page }) => {
  let created: unknown = null;
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const key = `${req.method()} ${pathname}`;
    if (pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/flags') return route.fulfill({ json: { version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } } });
    if (key === `GET /v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (key === 'GET /v1/consumer/businesses/salao-agata/balances') return route.fulfill({ json: balances });
    if (key === `POST /v1/consumer/appointments/${APPT}/series`) {
      created = req.postDataJSON();
      return route.fulfill({ status: 201, json: series('active', { payment_mode: 'package', package_account_id: NEW }) });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto(`http://koovela.localhost:4170/salao-agata/agendar/pagamento?appointment_id=${APPT}`);
  await expect(page.getByTestId('payment-confirmed')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole('link', { name: 'Repetir este agendamento' }).click();

  await expect(page.getByTestId('repeat-panel')).toBeVisible();
  await page.getByLabel('Pagamento das próximas vezes').selectOption('package');
  await expect(page.getByLabel(/^Pacote/).locator('option')).toHaveText(['Fisioterapia 10 (10 disponíveis)']);
  await expectNoA11yViolations(page);
  await page.getByTestId('repeat-confirm').click();
  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  expect(created).toEqual({ frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'package', package_account_id: NEW });
});

test('W10: a reserva confirmada sem pagamento também oferece "Repetir este agendamento"', async ({ page }) => {
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const key = `${req.method()} ${pathname}`;
    if (pathname.endsWith('/visits')) return route.fulfill({ status: 204 });
    if (key === 'GET /v1/public/salao-agata/availability') {
      return route.fulfill({
        json: { professionals: [{ professional_id: PRO, display_name: 'Paulo Nunes' }], days: [{ date: '2030-08-12', starts: [{ start: appt.start_at, professional_ids: [PRO] }] }] },
      });
    }
    if (key === 'POST /v1/consumer/businesses/salao-agata/appointments' || key === 'POST /v1/public/salao-agata/appointments') {
      return route.fulfill({ status: 201, json: { ...appt, state: 'RASCUNHO', hold_expires_at: new Date(Date.now() + 600_000).toISOString() } });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/confirm`) return route.fulfill({ json: appt });
    return route.fulfill({ status: 200, json: {} });
  });
  await page.goto('http://koovela.localhost:4170/salao-agata/agendar');
  await page.getByTestId('slot-list').getByRole('button').first().click();
  await page.getByRole('button', { name: 'Confirmar agendamento' }).click();
  await expect(page.getByRole('link', { name: 'Repetir este agendamento' })).toHaveAttribute('href', `http://app.koovela.localhost:4170/appointments/${APPT}?repeat=1`);
});

test('W16: sem cartão autorizado, permite autorizar cartão salvo para cobrança recorrente com axe AA', async ({ page }) => {
  let consented = false;
  let grantCalls = 0;
  let savedChoice: unknown = null;
  const current = series('awaiting_payment', { payment_mode: 'package', package_account_id: OLD });

  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: [current] } });
    if (key === 'GET /v1/consumer/businesses/salao-agata/balances') return route.fulfill({ json: { items: [balance(OLD, 'Fisioterapia 5', 0)] } });
    if (key === 'GET /v1/consumer/cards') {
      return route.fulfill({ json: { cards: [card('crd_saved_1', '8842', consented ? '2026-12-26T12:00:00.000Z' : null)] } });
    }
    if (key === 'POST /v1/consumer/cards/crd_saved_1/grant-recurring-consent') {
      grantCalls += 1;
      consented = true;
      return route.fulfill({ json: { card_id: 'crd_saved_1', consent: 'recurring', consent_recurring_at: '2026-12-26T12:00:00.000Z' } });
    }
    if (key === `POST /v1/series/${SERIES}/change-payment`) {
      savedChoice = req.postDataJSON();
      return route.fulfill({ json: series('active', { payment_mode: 'deposit_per_occurrence' }) });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto('/series');
  await expect(page.getByTestId('series-authorize-saved-card')).toBeVisible();
  await expect(page.getByTestId('series-authorize-saved-card')).toContainText('Visa •••• 8842');
  await expectNoA11yViolations(page);
  await page.getByTestId('series-authorize-card-btn').click();
  await expect(page.getByText('Cartão autorizado para cobrança recorrente.')).toBeVisible();
  await expect(page.getByTestId('series-payment-form')).toContainText(/R\$\s36,00 no Visa •••• 8842 por vez/);
  await page.getByTestId('series-payment-save').click();
  expect(grantCalls).toBe(1);
  await expect.poll(() => savedChoice).toEqual({ payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true });
});

test('W11: em Repetir com sinal, autoriza cartão salvo para cobrança recorrente com axe AA', async ({ page }) => {
  let grantCalls = 0;
  let created: unknown = null;

  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === `GET /v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (key === 'GET /v1/consumer/series') return route.fulfill({ json: { items: [] } });
    if (key === 'GET /v1/consumer/businesses/salao-agata/balances') return route.fulfill({ json: { items: [] } });
    if (key === 'GET /v1/consumer/cards') return route.fulfill({ json: { cards: [card('crd_w11', '9912', null)] } });
    if (key === 'POST /v1/consumer/cards/crd_w11/grant-recurring-consent') {
      grantCalls += 1;
      return route.fulfill({ json: { card_id: 'crd_w11', consent: 'recurring', consent_recurring_at: '2026-12-26T12:00:00.000Z' } });
    }
    if (key === `POST /v1/consumer/appointments/${APPT}/series`) {
      created = req.postDataJSON();
      return route.fulfill({ status: 201, json: series('active', { payment_mode: 'deposit_per_occurrence' }) });
    }
    return route.fulfill({ status: 200, json: { items: [] } });
  });

  await page.goto(`/appointments/${APPT}?repeat=1`);
  await expect(page.getByTestId('repeat-panel')).toBeVisible();
  await page.getByLabel('Pagamento das próximas vezes').selectOption('deposit_per_occurrence');
  await expect(page.getByTestId('repeat-authorize-saved-card')).toBeVisible();
  await expect(page.getByTestId('repeat-authorize-saved-card')).toContainText('Visa •••• 9912');
  await expectNoA11yViolations(page);
  await page.getByTestId('repeat-authorize-card-btn').click();
  await expect(page.getByText('Cartão autorizado para cobrança recorrente.')).toBeVisible();
  await page.getByTestId('repeat-confirm').click();
  await expect(page.locator('[data-screen-code="W16"]')).toBeVisible();
  expect(grantCalls).toBe(1);
  expect(created).toEqual({ frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true });
});

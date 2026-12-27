import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** Spec 014, US2 (REQ-FIL-013 e 014): a vaga ofertada na W19 até a confirmação, com a API simulada. */
const OFFER = '01950000-0000-7000-8000-0000000000a1';
const APPOINTMENT = '01950000-0000-7000-8000-0000000000b1';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const STARTS = ['2026-11-28T12:00:00.000Z', '2026-11-28T13:30:00.000Z', '2026-11-28T14:00:00.000Z'] as const;
const offer = (seconds = 892) => ({
  offer_id: OFFER, state: 'sent', business_name: 'Salão Ágata', business_slug: 'salao-agata', branch_name: 'Centro', item_name: 'Corte feminino', timezone: 'America/Sao_Paulo',
  expires_at: new Date(Date.now() + seconds * 1000).toISOString(), price: { amount_cents: 17000, currency: 'BRL' }, deposit: { amount_cents: 5100, currency: 'BRL' },
  options: STARTS.map((start_at, i) => ({ offer_id: i === 0 ? OFFER : `01950000-0000-7000-8000-0000000000a${i + 1}`, start_at, professional_name: i === 2 ? 'Bia Lopes' : 'Júlia Ramos' })),
});
const appointment = (state: string) => ({
  appointment_id: APPOINTMENT, branch_id: BR, item_kind: 'service', item_id: SV, state, service_name: 'Corte feminino', professional: { professional_id: SV, display_name: 'Júlia Ramos' },
  start_at: STARTS[1], end_at: STARTS[2], timezone: 'America/Sao_Paulo', hold_expires_at: new Date(Date.now() + 600_000).toISOString(), price: { amount_cents: 17000, currency: 'BRL' }, allowed_actions: [],
});
type Answer = { readonly status: number; readonly json?: unknown };

async function api(page: Page, over: { offers?: unknown[]; accept?: Answer; get?: Answer } = {}) {
  const sent: { path: string; body: unknown; key: string | undefined }[] = [];
  let offers = over.offers ?? [offer()];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/consumer/waitlist') return route.fulfill({ json: { items: [], offers } });
    if (pathname.startsWith('/v1/consumer/offers/')) {
      if (req.method() === 'GET') return route.fulfill(over.get ?? { json: offers[0] });
      sent.push({ path: pathname, body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
      offers = [];
      if (pathname.endsWith('/dismiss')) return route.fulfill({ status: 204 });
      return route.fulfill(over.accept ?? { status: 201, json: { appointment_id: APPOINTMENT, state: 'RASCUNHO', start_at: STARTS[1], hold_expires_at: null } });
    }
    if (pathname === `/v1/consumer/appointments/${APPOINTMENT}`) return route.fulfill({ json: appointment('RASCUNHO') });
    if (pathname === `/v1/consumer/appointments/${APPOINTMENT}/confirm`) return route.fulfill({ json: appointment('CONFIRMADO') });
    if (pathname === '/v1/flags') return route.fulfill({ json: { version: 'v1', flags: { 'scheduling.waitlist': true } } });
    return route.fulfill({ json: { items: [], days: [], professionals: [] } });
  });
  return sent;
}

test('pelo link do aviso, escolhe um dos três horários e confirma a reserva, com axe AA', async ({ page }) => {
  const sent = await api(page);
  await page.goto(`/oferta/${OFFER}`);
  await expect(page).toHaveURL(new RegExp(`/fila\\?oferta=${OFFER}$`));
  const card = page.getByRole('region', { name: 'Abriram 3 vagas para você' });
  await expect(card).toContainText('Corte feminino · Salão Ágata · R$ 170,00. Este estabelecimento pede sinal de R$ 51,00 para reservar.');
  await expect(card.getByRole('timer')).toHaveText(/^expira em 14:\d\d$/);
  await expect(card.getByRole('radio', { name: 'Sáb, 28 nov · 09:00 com Júlia Ramos' })).toBeChecked();
  await expectNoA11yViolations(page);
  await page.keyboard.press('Tab');
  await card.getByRole('radio', { name: 'Sáb, 28 nov · 09:00 com Júlia Ramos' }).press('ArrowDown');
  await expect(card.getByRole('radio', { name: 'Sáb, 28 nov · 10:30 com Júlia Ramos' })).toBeChecked();
  await card.getByRole('button', { name: 'Reservar agora' }).click();
  await expect(page.getByTestId('booking-summary')).toContainText('Júlia Ramos');
  await expect(page.getByTestId('hold-countdown')).toBeVisible();
  await page.getByTestId('booking-summary').getByRole('button', { name: 'Confirmar agendamento' }).click();
  await expect(page.getByTestId('booking-confirmed')).toBeVisible();
  expect(sent).toEqual([{ path: `/v1/consumer/offers/${OFFER}/accept`, body: { start_at: STARTS[1], channel: 'consumer_web' }, key: expect.any(String) }]);
});

test('quando outra pessoa foi mais rápida, avisa e a pessoa continua na fila', async ({ page }) => {
  await api(page, { accept: { status: 409, json: { code: 'offer.slot_already_filled' } } });
  await page.goto('/fila');
  await page.getByRole('button', { name: 'Reservar agora' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'A vaga já foi preenchida' })).toContainText('Você continua na fila. Avisamos quando abrir outra.');
  await expect(page.getByRole('button', { name: 'Reservar agora' })).toHaveCount(0);
  await expectNoA11yViolations(page);
});

test('no limite de agendamentos, mostra o motivo e mantém a vaga', async ({ page }) => {
  await api(page, { accept: { status: 409, json: { code: 'scheduling.future_limit_reached', detail: 'Você já tem 5 agendamentos futuros.' } } });
  await page.goto('/fila');
  await page.getByRole('button', { name: 'Reservar agora' }).click();
  await expect(page.getByRole('alert')).toContainText('Você já tem 5 agendamentos futuros.');
  await expect(page.getByRole('button', { name: 'Reservar agora' })).toBeEnabled();
});

test('dispensa a vaga', async ({ page }) => {
  const sent = await api(page);
  await page.goto('/fila');
  await page.getByRole('button', { name: 'Dispensar' }).click();
  await expect(page.getByText('Vaga dispensada. Você continua na fila.')).toBeVisible();
  expect(sent.map((x) => x.path)).toEqual([`/v1/consumer/offers/${OFFER}/dismiss`]);
});

test('o prazo acaba com a tela aberta, e o link antigo explica o que houve', async ({ page }) => {
  await api(page, { offers: [offer(2)] });
  await page.goto('/fila');
  await expect(page.getByRole('timer')).toBeVisible();
  await expect(page.getByText('O prazo da vaga acabou')).toBeVisible();
  await api(page, { offers: [], get: { status: 410, json: { code: 'offer.expired' } } });
  await page.goto(`/oferta/${OFFER}`);
  await expect(page.getByText('O prazo da vaga acabou')).toBeVisible();
});

test('horário ocioso: mostra o desconto e, ao dispensar, não diz que a pessoa está numa fila (US4)', async ({ page }) => {
  await api(page, { offers: [{ ...offer(), price: { amount_cents: 4800, currency: 'BRL' }, deposit: null, discount_bps: 2000, options: offer().options.slice(0, 1) }] });
  await page.goto('/fila');
  await expect(page.getByRole('region', { name: 'Abriu 1 vaga para você' })).toContainText('Corte feminino · Salão Ágata · R$ 48,00 (-20%)');
  await page.getByRole('button', { name: 'Dispensar' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Oferta dispensada.' })).toBeVisible();
  await expect(page.getByText('Você continua na fila')).toHaveCount(0);
});

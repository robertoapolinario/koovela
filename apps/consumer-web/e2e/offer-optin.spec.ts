import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** Spec 014, US5 (REQ-FIL-040 a 042): a pergunta sobre ofertas na W14 e a seção "Ofertas" na W20, com a API simulada. */
const APPOINTMENT = '01950000-0000-7000-8000-0000000000b1';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const BUSINESS = '0190f0a1-0000-7000-8000-0000000000f1';
const NORTE = '0190f0a1-0000-7000-8000-0000000000f2';
const appointment = (state: string) => ({
  appointment_id: APPOINTMENT, business_id: BUSINESS, branch_id: BR, item_kind: 'service', item_id: SV, state, service_name: 'Corte feminino', professional: { professional_id: SV, display_name: 'Júlia Ramos' },
  start_at: '2026-11-28T13:30:00.000Z', end_at: '2026-11-28T14:00:00.000Z', timezone: 'America/Sao_Paulo', hold_expires_at: new Date(Date.now() + 600_000).toISOString(), price: { amount_cents: 17000, currency: 'BRL' }, allowed_actions: [],
});
type Optin = { business_id: string; business_name: string; channels: string[] };

/** `ask`: o que o serviço responde para o negócio da confirmação (vazio em saúde e com a função desligada). */
async function api(page: Page, over: { ask?: Optin[]; profile?: Optin[]; saveStatus?: number; unsubscribeStatus?: number } = {}) {
  const sent: unknown[] = [];
  const unsubscribed: string[] = [];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === '/v1/consumer/offer-optins') {
      if (req.method() === 'GET') {
        return route.fulfill({ json: { items: url.searchParams.has('business_id') ? (over.ask ?? [{ business_id: BUSINESS, business_name: 'Salão Ágata', channels: [] }]) : (over.profile ?? []) } });
      }
      const body = req.postDataJSON() as { business_id: string; channels: string[] };
      sent.push(body);
      if (over.saveStatus) return route.fulfill({ status: over.saveStatus, json: { code: 'platform.unavailable' } });
      return route.fulfill({ json: { business_id: body.business_id, business_name: 'Salão Ágata', channels: body.channels } });
    }
    if (url.pathname.startsWith('/v1/public/offer-optins/unsubscribe/')) {
      unsubscribed.push(url.pathname.split('/').at(-1)!);
      return route.fulfill(over.unsubscribeStatus ? { status: over.unsubscribeStatus, json: { code: 'optin.invalid_signature' } } : { status: 204 });
    }
    if (url.pathname === `/v1/consumer/appointments/${APPOINTMENT}`) return route.fulfill({ json: appointment('RASCUNHO') });
    if (url.pathname === `/v1/consumer/appointments/${APPOINTMENT}/confirm`) return route.fulfill({ json: appointment('CONFIRMADO') });
    if (url.pathname === '/v1/flags') return route.fulfill({ json: { version: 'v1', flags: {} } });
    return route.fulfill({ json: { items: [], days: [], professionals: [], groups: [] } });
  });
  return { sent, unsubscribed };
}

async function confirm(page: Page) {
  await page.goto(`http://koovela.localhost:4170/salao-agata/agendar?reserva=${APPOINTMENT}`);
  await page.getByTestId('booking-summary').getByRole('button', { name: 'Confirmar agendamento' }).click();
  await expect(page.getByTestId('booking-confirmed')).toBeVisible();
}
const question = (page: Page) => page.getByRole('region', { name: 'Quer saber quando sobrar horário com desconto?' });

test('depois de confirmar, aceita ofertas pelo canal escolhido, sem canal marcado antes, com axe AA', async ({ page }) => {
  const { sent } = await api(page);
  await confirm(page);
  const box = question(page);
  await expect(box).toContainText('O Salão Ágata avisa você quando abrir uma vaga com desconto. Você pode sair quando quiser.');
  for (const name of ['Push', 'SMS', 'E-mail']) await expect(box.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false');
  await expect(box.getByText('WhatsApp')).toHaveCount(0);
  await box.getByRole('button', { name: 'Quero receber' }).click();
  await expect(box.getByRole('alert')).toContainText('Escolha por onde quer receber.');
  expect(sent).toEqual([]);
  await box.getByRole('button', { name: 'Push' }).click();
  await box.getByRole('button', { name: 'E-mail' }).click();
  await expectNoA11yViolations(page);
  await box.getByRole('button', { name: 'Quero receber' }).click();
  await expect(page.getByText('Combinado. Para sair, desligue as ofertas em Perfil, Notificações.')).toBeVisible();
  expect(sent).toEqual([{ business_id: BUSINESS, channels: ['push', 'email'], text_version: 'offers-confirmation-1', device: 'consumer_web' }]);
});

test('"Não, obrigado" fecha a pergunta e nada é registrado', async ({ page }) => {
  const { sent } = await api(page);
  await confirm(page);
  await question(page).getByRole('button', { name: 'Não, obrigado' }).click();
  await expect(question(page)).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('não pergunta em saúde nem a quem já aceitou', async ({ page }) => {
  await api(page, { ask: [] });
  const answered = page.waitForResponse('**/v1/consumer/offer-optins?**');
  await confirm(page);
  await answered;
  await expect(question(page)).toHaveCount(0);
  await page.context().unrouteAll();
  await api(page, { ask: [{ business_id: BUSINESS, business_name: 'Salão Ágata', channels: ['push'] }] });
  const again = page.waitForResponse('**/v1/consumer/offer-optins?**');
  await confirm(page);
  await again;
  await expect(question(page)).toHaveCount(0);
});

const PROFILE = [
  { business_id: NORTE, business_name: 'Barbearia Norte', channels: ['push'] },
  { business_id: BUSINESS, business_name: 'Salão Ágata', channels: ['push', 'email'] },
];

test('no perfil, liga e desliga cada canal na hora, com axe AA', async ({ page }) => {
  const { sent } = await api(page, { profile: PROFILE });
  await page.goto('/perfil/notificacoes');
  const offers = page.getByRole('region', { name: 'Ofertas' });
  const email = offers.getByRole('button', { name: 'E-mail de Salão Ágata' });
  await expect(email).toHaveAttribute('aria-pressed', 'true');
  await expect(offers.getByRole('button', { name: 'SMS de Barbearia Norte' })).toHaveAttribute('aria-pressed', 'false');
  await expectNoA11yViolations(page);
  await email.click();
  await expect(email).toHaveAttribute('aria-pressed', 'false');
  expect(sent).toEqual([{ business_id: BUSINESS, channels: ['push'], text_version: 'offers-profile-1', device: 'consumer_web' }]);
});

test('no perfil, se não salvar, o canal volta como estava', async ({ page }) => {
  await api(page, { profile: PROFILE, saveStatus: 503 });
  await page.goto('/perfil/notificacoes');
  const offers = page.getByRole('region', { name: 'Ofertas' });
  await offers.getByRole('button', { name: 'Push de Barbearia Norte' }).click();
  await expect(offers.getByRole('alert')).toContainText('Não foi possível salvar. Tente de novo.');
  await expect(offers.getByRole('button', { name: 'Push de Barbearia Norte' })).toHaveAttribute('aria-pressed', 'true');
});

test('o link de descadastro vale ao abrir, e um link inválido explica o que fazer', async ({ page }) => {
  const { unsubscribed } = await api(page);
  await page.goto('/perfil/notificacoes?sair=abc_DEF-1');
  await expect(page.getByText('Pronto. Você não recebe mais estas ofertas por aqui.')).toBeVisible();
  expect(new Set(unsubscribed)).toEqual(new Set(['abc_DEF-1']));
  await page.context().unrouteAll();
  await api(page, { unsubscribeStatus: 400 });
  await page.goto('/perfil/notificacoes?sair=alterado');
  await expect(page.getByText('Este link de descadastro não vale mais. Desligue as ofertas nesta tela.')).toBeVisible();
});

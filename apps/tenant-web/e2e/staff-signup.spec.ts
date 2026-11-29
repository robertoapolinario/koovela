import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T102 — conta de equipe criada pela própria pessoa (spec 003, correção de 2026-11-29; REQ-IDN-082/083):
 * criar conta, ver "confira seu e-mail", abrir o link, cadastrar o segundo fator e, sem tenant, seguir
 * para o onboarding (O01). API simulada na rede do navegador; regras nos testes do identity.
 */
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const M = '0190f0a1-0000-7000-8000-0000000000e1';
const session = { session_id: M, kind: 'staff', expires_in: 900, access_expires_at: '2026-11-29T12:15:00.000Z', active_tenant_id: null, tenants: [] };

async function mockApi(page: Page, state: { signups: unknown[]; confirms: unknown[]; turnstile: boolean }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().method() === 'GET' ? undefined : (route.request().postDataJSON() as Record<string, unknown>);
    switch (url.pathname) {
      case '/v1/auth/staff/signup':
        if (state.turnstile && !body?.turnstile_token) return route.fulfill({ status: 400, json: { type: 'x', title: 'Confirme que você não é um robô', status: 400, code: 'identity.turnstile_required', request_id: M } });
        state.signups.push(body);
        return route.fulfill({ status: 202, body: '' });
      case '/v1/auth/staff/signup/confirm':
        state.confirms.push(body);
        return String(body?.token).startsWith('vencido')
          ? route.fulfill({ status: 400, json: { type: 'x', title: 'Link inválido', status: 400, code: 'identity.signup_invalid', request_id: M, detail: 'Faça o cadastro de novo para receber outro link.' } })
          : route.fulfill({ json: { mfa_challenge_id: C } });
      case '/v1/auth/staff/mfa/totp/enroll':
        return route.fulfill({ json: { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Koovela:marina@sintetico.test?secret=JBSWY3DPEHPK3PXP&issuer=Koovela' } });
      case '/v1/auth/staff/mfa/totp/confirm':
        return route.fulfill({ json: { ...session, recovery_codes: Array.from({ length: 10 }, (_, i) => `abcdefgh2${i}`) } });
      default:
        return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-29T12:00:00.000Z', checks: [] } });
    }
  });
}

test('criar conta pelo painel: confira seu e-mail, com a mesma resposta para qualquer e-mail', async ({ page }) => {
  const state = { signups: [] as unknown[], confirms: [] as unknown[], turnstile: false };
  await mockApi(page, state);
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Criar conta' }).click();
  await expect(page.locator('[data-screen-code]')).toHaveAttribute('data-screen-code', 'O01-account');
  await expectNoA11yViolations(page);
  await page.getByLabel('Seu nome').fill('Marina Costa');
  await page.getByLabel('E-mail').fill('marina@sintetico.test');
  await page.getByLabel('Crie uma senha').fill('correto-cavalo-bateria-grampo');
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('status')).toContainText('marina@sintetico.test');
  expect(state.signups).toEqual([{ email: 'marina@sintetico.test', display_name: 'Marina Costa', password: 'correto-cavalo-bateria-grampo' }]);
  await expectNoA11yViolations(page);
});

test('anti-robô aparece quando a API pede', async ({ page }) => {
  const state = { signups: [] as unknown[], confirms: [] as unknown[], turnstile: true };
  await mockApi(page, state);
  await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.turnstile={render:(el,o)=>o.callback("tok-e2e")}' }));
  await page.goto('/criar-conta');
  await page.getByLabel('Seu nome').fill('Marina Costa');
  await page.getByLabel('E-mail').fill('marina@sintetico.test');
  await page.getByLabel('Crie uma senha').fill('correto-cavalo-bateria-grampo');
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByTestId('turnstile')).toBeAttached();
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page.getByRole('status')).toBeVisible();
  expect(state.signups).toEqual([expect.objectContaining({ turnstile_token: 'tok-e2e' })]);
});

test('link do e-mail: segundo fator obrigatório e, sem tenant, segue para o onboarding', async ({ page }) => {
  const state = { signups: [] as unknown[], confirms: [] as unknown[], turnstile: false };
  await mockApi(page, state);
  await page.goto(`/confirmar-conta?token=${'a'.repeat(43)}`);
  await expect(page.getByRole('heading', { name: 'Proteja sua conta' })).toBeVisible();
  expect(state.confirms).toEqual([{ token: 'a'.repeat(43), surface: 'tenant_web' }]);
  await expectNoA11yViolations(page);
  await page.getByLabel('Código de 6 dígitos').fill('123456');
  await page.getByRole('button', { name: 'Confirmar e entrar' }).click();
  await page.getByRole('button', { name: 'Guardei, continuar' }).click();
  await expect(page).toHaveURL(/\/onboarding\/o01$/);
});

test('link vencido: aviso e caminho para fazer o cadastro de novo', async ({ page }) => {
  await mockApi(page, { signups: [], confirms: [], turnstile: false });
  await page.goto(`/confirmar-conta?token=vencido${'a'.repeat(30)}`);
  await expect(page.getByRole('alert')).toHaveText('Faça o cadastro de novo para receber outro link.');
  await expect(page.getByRole('link', { name: 'Fazer o cadastro de novo' })).toHaveAttribute('href', '/criar-conta');
  await expectNoA11yViolations(page);
});

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T067 — back-office: ativação da conta (senha → segundo fator), menu filtrado pelo perfil pela matriz
 * (Suporte vê Impersonation e não vê Schemas) e contas da Gestão (criar e desativar). API simulada.
 */
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const ME = (profile: string) => ({ account_id: C, display_name: 'Rafael Lima', email: 'rafael@sintetico.test', profile, support_level: profile === 'support' ? 'n2' : null, state: 'active', mfa_enrolled: true });

async function mockApi(page: Page, profile: string, state: { created: unknown[]; deactivated: string[] } = { created: [], deactivated: [] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: ME(profile) });
    if (url.pathname === '/v1/admin/platform-admins' && method === 'GET') {
      return route.fulfill({ json: { accounts: [ME('sre'), { ...ME('support'), account_id: '0190f0a1-0000-7000-8000-0000000000d1', display_name: 'Ana Suporte', email: 'ana@sintetico.test', state: state.deactivated.length ? 'deactivated' : 'active' }] } });
    }
    if (url.pathname === '/v1/admin/platform-admins' && method === 'POST') {
      state.created.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { account_id: '0190f0a1-0000-7000-8000-0000000000e1' } });
    }
    if (url.pathname.endsWith('/deactivate')) {
      state.deactivated.push(url.pathname);
      return route.fulfill({ status: 204, body: '' });
    }
    if (url.pathname === '/v1/auth/staff/activate') return route.fulfill({ json: { mfa_challenge_id: C } });
    if (url.pathname === '/v1/auth/staff/mfa/totp/enroll') return route.fulfill({ json: { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Koovela:r?secret=JBSWY3DPEHPK3PXP' } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

test('ativação: senha e depois o cadastro do segundo fator', async ({ page }) => {
  await mockApi(page, 'support');
  await page.goto(`/ativar?token=${'t'.repeat(43)}`);
  await expect(page).toHaveTitle(/Ativar conta da Gestão/);
  await expectNoA11yViolations(page);
  await page.getByLabel('Crie uma senha').fill('uma senha boa e longa');
  await page.getByRole('button', { name: 'Definir senha' }).click();
  await expect(page.getByRole('heading', { name: 'Proteja sua conta' })).toBeVisible();
  await expect(page.getByTestId('totp-secret')).toHaveText('JBSWY3DPEHPK3PXP');
});

test('Suporte vê Acesso assistido (G05) e não vê Esquemas (G03) nem Contas', async ({ page }) => {
  await mockApi(page, 'support');
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: 'Navegação principal' });
  await expect(nav.getByRole('link', { name: 'Acesso assistido' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Esquemas' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Contas da Gestão' })).toHaveCount(0);
});

test('SRE: cria conta de Suporte N2 e desativa outra', async ({ page }) => {
  const state = { created: [] as unknown[], deactivated: [] as string[] };
  await mockApi(page, 'sre', state);
  await page.goto('/contas');
  await expect(page.locator('[data-screen-code="G-contas"]')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Contas da Gestão' })).toBeVisible();
  await page.getByLabel('E-mail').fill('nova@sintetico.test');
  await page.getByLabel('Perfil').selectOption('support');
  await page.getByLabel('Nível de suporte').selectOption('n2');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Criar e enviar ativação' }).click();
  await expect(page.getByText('Conta criada. O link de ativação foi por e-mail.')).toBeVisible();
  expect(state.created).toEqual([{ email: 'nova@sintetico.test', profile: 'support', support_level: 'n2' }]);
  await page.getByRole('row', { name: /Ana Suporte/ }).getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByText(/Conta desativada/)).toBeVisible();
  expect(state.deactivated).toEqual(['/v1/admin/platform-admins/0190f0a1-0000-7000-8000-0000000000d1/deactivate']);
  await expectNoA11yViolations(page);
});

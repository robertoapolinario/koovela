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

test('G05: abre sessão com justificativa, escopo e duração, confirma com o segundo fator e encerra', async ({ page }) => {
  const opened: unknown[] = [];
  const stepUps: unknown[] = [];
  const ended: string[] = [];
  let mfaDone = false;
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: ME('support') });
    if (url.pathname === '/v1/admin/support-sessions' && method === 'POST') {
      opened.push(route.request().postDataJSON());
      if (!mfaDone) return route.fulfill({ status: 403, json: { type: 'x', title: 'Confirme que é você', status: 403, code: 'identity.step_up_required', request_id: C } });
      return route.fulfill({ status: 201, json: { session_id: C, kind: 'support', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z', support_session_id: '0190f0a1-0000-7000-8000-0000000000f1', expires_at: '2099-11-28T12:30:00.000Z', read_only: true } });
    }
    if (url.pathname === '/v1/admin/support-sessions') {
      return route.fulfill({ json: { sessions: mfaDone && !ended.length ? [{ support_session_id: '0190f0a1-0000-7000-8000-0000000000f1', tenant_id: '0190f0a1-0000-7000-8000-00000000000a', agent_name: 'Rafael Lima', justification: 'Chamado 48213: comissão diverge da prévia', ticket_ref: '48213', started_at: '2026-11-28T12:00:00.000Z', expires_at: '2099-11-28T12:30:00.000Z', ended_at: null, end_reason: null, read_only: true, actions: [] }] : [] } });
    }
    if (url.pathname === '/v1/auth/step-up') {
      stepUps.push(route.request().postDataJSON());
      mfaDone = true;
      return route.fulfill({ json: { session_id: C, kind: 'platform_admin', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z' } });
    }
    if (url.pathname.endsWith('/end')) {
      ended.push(url.pathname);
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
  await page.goto('/impersonation');
  await expect(page.locator('[data-screen-code="G05"]')).toBeVisible();
  await page.getByLabel('Tenant (ID)').fill('0190f0a1-0000-7000-8000-00000000000a');
  await page.getByLabel('Chamado').fill('48213');
  await page.getByLabel('Justificativa (obrigatória)').fill('Chamado 48213: comissão diverge da prévia');
  await page.getByRole('button', { name: '60 min' }).click();
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Confirmar com MFA e iniciar' }).click();
  await page.getByLabel('Código de 6 dígitos').fill('123456');
  await page.getByRole('button', { name: 'Confirmar e iniciar' }).click();
  await expect(page.getByText('Sessão iniciada.', { exact: false })).toBeVisible();
  expect(stepUps).toEqual([{ method: 'totp', code: '123456' }]);
  expect(opened.at(-1)).toEqual({ tenant_id: '0190f0a1-0000-7000-8000-00000000000a', justification: 'Chamado 48213: comissão diverge da prévia', ticket_ref: '48213', duration_minutes: 60, scope: 'read' });
  await expect(page.getByTestId('active-session')).toContainText('Escopo: leitura');
  await page.getByRole('button', { name: 'Encerrar sessão' }).click();
  await expect(page.getByText('Sessão encerrada.')).toBeVisible();
  expect(ended).toEqual(['/v1/admin/support-sessions/0190f0a1-0000-7000-8000-0000000000f1/end']);
});

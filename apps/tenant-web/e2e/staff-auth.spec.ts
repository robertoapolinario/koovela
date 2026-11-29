import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T050 — entrada da equipe no painel: entrar, cadastrar o segundo fator (com os códigos de
 * recuperação), convidar uma Recepção, aceitar o convite e ver a equipe (P15), com axe. A API é
 * simulada na rede do navegador (o contrato e as regras estão cobertos nos testes do identity).
 */
const T = '0190f0a1-0000-7000-8000-00000000000a';
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const M = '0190f0a1-0000-7000-8000-0000000000e1';
const session = { session_id: M, kind: 'staff', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z', active_tenant_id: T, tenants: [{ tenant_id: T, roles: ['owner'] }] };

type State = { invites: unknown[]; accepted: unknown[]; mfa: unknown[]; members: { membership_id: string; person_id: string; display_name: string; role: string; branch_ids: string[]; grants: string[] }[] };

async function mockApi(page: Page, state: State) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const body = method === 'GET' || method === 'DELETE' ? undefined : (route.request().postDataJSON() as Record<string, unknown>);
    switch (url.pathname) {
      case '/v1/auth/staff/login':
        return body?.password === 'senha certa e longa'
          ? route.fulfill({ json: { mfa_challenge_id: C, methods: [], enrollment_required: true } })
          : route.fulfill({ status: 401, json: { type: 'x', title: 'E-mail ou senha incorretos', status: 401, code: 'identity.login_failed', request_id: M, detail: 'Confira os dados e tente de novo.' } });
      case '/v1/auth/staff/mfa/totp/enroll':
        return route.fulfill({ json: { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Koovela:dona@sintetico.test?secret=JBSWY3DPEHPK3PXP&issuer=Koovela' } });
      case '/v1/auth/staff/mfa/totp/confirm':
        state.mfa.push(body);
        return route.fulfill({ json: { ...session, recovery_codes: Array.from({ length: 10 }, (_, i) => `abcdefgh2${i}`) } });
      case '/v1/tenant/team':
        return route.fulfill({ json: { members: state.members, invitations: state.invites.map((_, i) => ({ invitation_id: `0190f0a1-0000-7000-8000-00000000010${i}`, email: 'recepcao@sintetico.test', role: 'receptionist', state: state.accepted.length ? 'accepted' : 'pending', expires_at: '2026-12-05T12:00:00.000Z', accepted_by: state.accepted.length ? 'Recepção Um' : null, accepted_at: state.accepted.length ? '2026-11-29T12:00:00.000Z' : null })) } });
      case '/v1/tenant/team/invitations':
        state.invites.push(body);
        return route.fulfill({ status: 201, json: { invitation_id: '0190f0a1-0000-7000-8000-000000000100', expires_at: '2026-12-05T12:00:00.000Z' } });
      default:
        if (url.pathname.startsWith('/v1/invitations/')) {
          state.accepted.push(body);
          state.members.push({ membership_id: '0190f0a1-0000-7000-8000-0000000000e2', person_id: M, display_name: 'Recepção Um', role: 'receptionist', branch_ids: ['b1'], grants: [] });
          return route.fulfill({ json: { tenant_id: T, mfa_challenge_id: C, enrollment_required: true } });
        }
        return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
    }
  });
}

test('entrar, cadastrar o segundo fator e guardar os códigos de recuperação', async ({ page }) => {
  const state: State = { invites: [], accepted: [], mfa: [], members: [{ membership_id: M, person_id: M, display_name: 'Marina Costa', role: 'owner', branch_ids: [], grants: [] }] };
  await mockApi(page, state);
  await page.goto('/entrar');
  await expect(page.locator('[data-screen-code]')).toHaveAttribute('data-screen-code', 'W05-staff-login');
  await expect(page).toHaveTitle(/Entrar no painel/);
  await expectNoA11yViolations(page);
  await page.getByLabel('E-mail').fill('dona@sintetico.test');
  await page.getByLabel('Senha').fill('senha errada');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Confira os dados e tente de novo.');
  await page.getByLabel('Senha').fill('senha certa e longa');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Proteja sua conta' })).toBeVisible();
  await expect(page.getByTestId('totp-secret')).toHaveText('JBSWY3DPEHPK3PXP');
  await expect(page.getByRole('img', { name: 'QR code para o aplicativo autenticador' })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByLabel('Código de 6 dígitos').fill('123456');
  await page.getByRole('button', { name: 'Confirmar e entrar' }).click();
  await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
  expect(state.mfa).toEqual([{ mfa_challenge_id: C, code: '123456' }]);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Guardei, continuar' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('P15: convidar uma Recepção, aceitar o convite e ver quem aceitou', async ({ page, browser }) => {
  const state: State = { invites: [], accepted: [], mfa: [], members: [{ membership_id: M, person_id: M, display_name: 'Marina Costa', role: 'owner', branch_ids: [], grants: [] }] };
  await mockApi(page, state);
  await page.goto('/team');
  await expect(page.locator('[data-screen-code]')).toHaveAttribute('data-screen-code', 'P15');
  await expect(page.getByText('Marina Costa', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Convidar colaborador' }).click();
  await page.getByLabel('E-mail').fill('recepcao@sintetico.test');
  await page.getByLabel('Papel').selectOption('receptionist');
  await page.getByLabel('Filiais (IDs separados por vírgula)').fill('0190f0a1-0000-7000-8000-0000000000b1');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(page.getByText('Convite enviado.')).toBeVisible();
  expect(state.invites).toEqual([{ email: 'recepcao@sintetico.test', role: 'receptionist', branch_ids: ['0190f0a1-0000-7000-8000-0000000000b1'] }]);
  await expect(page.getByText('Pendente')).toBeVisible();

  // Aceite em outra janela (outro navegador).
  const ctx = await browser.newContext({ baseURL: 'http://painel.koovela.localhost:4171' });
  const other = await ctx.newPage();
  await mockApi(other, state);
  await other.goto(`/convite?token=${'t'.repeat(43)}`);
  await expect(other).toHaveTitle(/Aceitar convite/);
  await other.getByLabel('Seu nome').fill('Recepção Um');
  await other.getByLabel('Crie uma senha').fill('uma senha boa e longa');
  await expectNoA11yViolations(other);
  await other.getByRole('button', { name: 'Aceitar convite' }).click();
  await expect(other.getByRole('heading', { name: 'Proteja sua conta' })).toBeVisible();
  expect(state.accepted).toEqual([{ display_name: 'Recepção Um', password: 'uma senha boa e longa', surface: 'tenant_web' }]);

  await ctx.close();
  await page.reload();
  await expect(page.getByText('Aceito por Recepção Um em 29/11/2026')).toBeVisible();
  await expectNoA11yViolations(page);
});

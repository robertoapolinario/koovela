import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T037 — W12 (Figma 48:750) e a confirmação do e-mail: dados enviados, aviso do link, volta à ação. */
const ME = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
const profile = (extra: Record<string, unknown> = {}) => ({ consumer_id: ME, name: 'Ana', phone_masked: '+55 11 9****-4321', email: null, email_verified: false, cpf_masked: null, birth_date: null, profile_stage: 1, ...extra });

async function mockApi(page: Page, state: { verified: boolean; patches: unknown[]; confirms: unknown[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/consumer/me' && method === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, string>;
      state.patches.push(body);
      return route.fulfill({ json: profile({ email: body.email, email_verified: state.verified, cpf_masked: '***.444.777-**', birth_date: body.birth_date, profile_stage: state.verified ? 2 : 1 }) });
    }
    if (url.pathname === '/v1/consumer/me') return route.fulfill({ json: profile() });
    if (url.pathname === '/v1/auth/email/confirm') {
      state.confirms.push(route.request().postDataJSON());
      return route.fulfill({ json: { kind: 'consumer', profile_stage: 2 } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

test('W12: envia os dados, avisa do link e fica acessível', async ({ page }) => {
  const state = { verified: false, patches: [] as unknown[], confirms: [] as unknown[] };
  await mockApi(page, state);
  await page.goto('/perfil/etapa-2?volta=/loyalty');
  await expect(page.locator('[data-screen-code]')).toHaveAttribute('data-screen-code', 'W12');
  await expectNoA11yViolations(page);
  await page.getByLabel('E-mail').fill('ana@exemplo.com.br');
  await page.getByLabel('CPF').fill('11144477735');
  await expect(page.getByLabel('CPF')).toHaveValue('111.444.777-35');
  await page.getByLabel('Data de nascimento').fill('1992-03-14');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await expect(page.getByTestId('email-pending')).toContainText('ana@exemplo.com.br');
  expect(state.patches).toEqual([{ email: 'ana@exemplo.com.br', cpf: '11144477735', birth_date: '1992-03-14' }]);
  await expect(page.getByLabel('CPF')).toHaveValue('***.444.777-**');
  await expectNoA11yViolations(page);
});

test('W12: com o e-mail confirmado, completa e volta à ação', async ({ page }) => {
  const state = { verified: true, patches: [] as unknown[], confirms: [] as unknown[] };
  await mockApi(page, state);
  await page.goto('/perfil/etapa-2?volta=/loyalty');
  await page.getByLabel('E-mail').fill('ana@exemplo.com.br');
  await page.getByLabel('CPF').fill('11144477735');
  await page.getByLabel('Data de nascimento').fill('1992-03-14');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await expect(page).toHaveURL(/\/loyalty$/);
});

test('confirmação de e-mail: envia o token e o tira da barra de endereço', async ({ page }) => {
  const state = { verified: false, patches: [] as unknown[], confirms: [] as unknown[] };
  await mockApi(page, state);
  await page.goto(`/confirmar-email?token=${'t'.repeat(43)}`);
  await expect(page.getByTestId('confirm-state')).toHaveText('E-mail confirmado.');
  expect(state.confirms).toEqual([{ token: 't'.repeat(43) }]);
  expect(new URL(page.url()).search).toBe('');
  await expectNoA11yViolations(page);
});

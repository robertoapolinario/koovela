import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** G02 · ações mínimas da spec 005 (T041/T048): troca de slug com justificativa e faixa do sinal de saúde, com axe. */
async function mockApi(page: Page, calls: { path: string; body: unknown }[]) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: { account_id: '0190f0a1-0000-7000-8000-0000000000d1', display_name: 'Bruno SRE', email: 'sre@exemplo.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true } });
    if (url.pathname === '/v1/admin/settings/health-deposit-range' && method === 'GET') return route.fulfill({ status: 404, json: { type: 'x', title: 'Não configurado', status: 404, code: 'tenancy.setting_missing', request_id: 'r' } });
    if (method !== 'GET') calls.push({ path: url.pathname, body: route.request().postDataJSON() });
    if (url.pathname === '/v1/admin/settings/health-deposit-range') return route.fulfill({ json: { min_cents: 1000, max_cents: 5000, currency: 'BRL', version: 1 } });
    if (url.pathname.startsWith('/v1/admin/slugs/')) return route.fulfill({ json: { old_slug: 'studio-antigo', new_slug: 'studio-novo', old_state: 'redirect' } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [] } });
  });
}

test('G02: trocar slug publicado e definir a faixa do sinal (sem padrão no código)', async ({ page }) => {
  const calls: { path: string; body: unknown }[] = [];
  await mockApi(page, calls);
  await page.goto('/tenants');
  await expect(page.locator('[data-screen-code="G02"]')).toBeVisible();
  await expect(page.getByText('Ainda sem faixa: nas verticais de saúde, o sinal não se aplica.')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByLabel('Endereço atual').fill('studio-antigo');
  await page.getByLabel('Novo endereço').fill('studio-novo');
  await page.getByLabel('Justificativa (chamado, quem pediu)').first().fill('Pedido do Proprietário, chamado 123');
  await page.getByRole('button', { name: 'Trocar endereço' }).click();
  await expect(page.getByText('koovela.com/studio-antigo agora redireciona para koovela.com/studio-novo.')).toBeVisible();
  await page.getByLabel('Mínimo (R$)').fill('10,00');
  await page.getByLabel('Máximo (R$)').fill('50,00');
  await page.getByLabel('Justificativa (chamado, quem pediu)').nth(1).fill('Faixa aprovada pela PEN-08');
  await page.getByRole('button', { name: 'Salvar nova faixa' }).click();
  await expect(page.getByText('Faixa em vigor: R$ 10.00 a R$ 50.00 (versão 1).')).toBeVisible();
  expect(calls).toEqual([
    { path: '/v1/admin/slugs/studio-antigo/change', body: { new_slug: 'studio-novo', justification: 'Pedido do Proprietário, chamado 123', block_old: false } },
    { path: '/v1/admin/settings/health-deposit-range', body: { min_cents: 1000, max_cents: 5000, currency: 'BRL', justification: 'Faixa aprovada pela PEN-08' } },
  ]);
});

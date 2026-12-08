import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T055 — G09 (Figma 18:1236): prévia de afetados, salvar, reverter, interruptor e axe. API simulada. */
const flag = (key: string, type: string, version: number, config: Record<string, unknown>, affected: number) => ({
  flag_key: key,
  type,
  description: `Flag de teste ${key}`,
  owner: 'sre',
  safe_value: type === 'kill_switch',
  remove_by: type === 'release' ? '2027-03-31' : null,
  state: 'active',
  version,
  last_evaluated_at: null,
  client: true,
  environments: { production: { config, affected_tenants: affected }, staging: { config: { default: false }, affected_tenants: 0 } },
});

async function mockApi(page: Page, state: { changes: { body: Record<string, unknown>; ifMatch: string | null }[]; reverts: unknown[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: { account_id: '0190f0a1-0000-7000-8000-0000000000d1', display_name: 'Bruno SRE', email: 'sre@exemplo.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true } });
    if (url.pathname === '/v1/admin/flags') return route.fulfill({ json: { items: [flag('platform.example_banner', 'release', 3, { default: false, percentage: 2500 }, 4), flag('payments.checkout_kill', 'kill_switch', 2, { default: true }, 16)] } });
    if (url.pathname.endsWith('/versions')) return route.fulfill({ json: { items: [{ version: 3, environment: 'production', config: { default: false, percentage: 2500 }, author_id: '0190f0a1-0000-7000-8000-0000000000d1', justification: 'um quarto dos tenants', created_at: '2026-11-28T10:00:00.000Z', reverted_from: null }, { version: 2, environment: 'production', config: { default: false }, author_id: '0190f0a1-0000-7000-8000-0000000000d1', justification: 'desligada', created_at: '2026-11-27T10:00:00.000Z', reverted_from: null }] } });
    if (url.pathname.endsWith('/revert')) {
      state.reverts.push(route.request().postDataJSON());
      return route.fulfill({ json: { flag_key: 'platform.example_banner', version: 4, affected_tenants: 0, dry_run: false } });
    }
    if (url.pathname.startsWith('/v1/admin/flags/') && method === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.changes.push({ body, ifMatch: route.request().headers()['if-match'] ?? null });
      return route.fulfill({ json: { flag_key: url.pathname.split('/').pop(), version: body.dry_run ? 3 : 4, affected_tenants: 16, dry_run: Boolean(body.dry_run) } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

test('G09: lista, prévia de afetados e nova versão com If-Match', async ({ page }) => {
  const state = { changes: [] as { body: Record<string, unknown>; ifMatch: string | null }[], reverts: [] as unknown[] };
  await mockApi(page, state);
  await page.goto('/feature-flags');
  await expect(page.locator('[data-screen-code="G09"]')).toBeVisible();
  await expect(page.getByTestId('flag-row')).toHaveCount(2);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'platform.example_banner' }).click();
  await page.getByLabel('Ligada para todos por padrão').check();
  const save = page.getByRole('button', { name: 'Salvar nova versão' });
  await page.getByLabel('Justificativa').fill('liberado para todos depois do piloto');
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Ver tenants afetados' }).click();
  await expect(page.getByTestId('flag-preview')).toContainText('16 tenant');
  await save.click();
  await expect(page.getByText(/Nova versão salva/)).toBeVisible();
  expect(state.changes.map((c) => c.body.dry_run ?? false)).toEqual([true, false]);
  expect(state.changes[1]).toMatchObject({ ifMatch: '"3"', body: { environment: 'production', config: { default: true, percentage: 2500 } } });
  await expectNoA11yViolations(page);
});

test('G09: voltar a uma versão num passo e acionar o interruptor', async ({ page }) => {
  const state = { changes: [] as { body: Record<string, unknown>; ifMatch: string | null }[], reverts: [] as unknown[] };
  await mockApi(page, state);
  await page.goto('/feature-flags');
  await page.getByRole('button', { name: 'platform.example_banner' }).click();
  await page.getByLabel('Justificativa').fill('voltar: erro na faixa de exemplo');
  await page.getByRole('button', { name: 'Voltar para a v2' }).click();
  await expect(page.getByText(/voltou à configuração da v2/)).toBeVisible();
  expect(state.reverts).toEqual([{ to_version: 2, justification: 'voltar: erro na faixa de exemplo' }]);
  await page.getByRole('button', { name: 'payments.checkout_kill' }).click();
  await page.getByLabel(/Desligar o interruptor de emergência/).check();
  await page.getByLabel('Justificativa').fill('checkout com erro de cobrança');
  await page.getByRole('button', { name: 'Ver tenants afetados' }).click();
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  expect(state.changes.at(-1)?.body).toMatchObject({ config: { kill_switch_off: true } });
});

test('G09: carga inesperada sem items exibe alerta sem quebrar a página', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/admin/me') return route.fulfill({ json: { account_id: '0190f0a1-0000-7000-8000-0000000000d1', display_name: 'Bruno SRE', email: 'sre@exemplo.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true } });
    if (pathname === '/v1/admin/flags') return route.fulfill({ json: {} });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
  await page.goto('/feature-flags');
  await expect(page.locator('[data-screen-code="G09"]')).toBeVisible();
  await expect(page.getByRole('alert')).toBeVisible();
});

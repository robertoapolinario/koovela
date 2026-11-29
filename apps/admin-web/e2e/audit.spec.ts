import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T044 — G10 (Figma 18:1472): filtros, paginação, exportação com justificativa e axe. API simulada. */
const item = (seq: number, o: Record<string, unknown> = {}) => ({
  seq,
  audit_id: `0190f0a1-0000-7000-8000-${String(seq).padStart(12, '0')}`,
  occurred_at: '2026-11-23T20:52:00.000Z',
  category: 'support',
  action: 'support_session.open',
  result: 'allowed',
  actor_id: '0190f0a1-0000-7000-8000-0000000000a1',
  actor_profile: 'support',
  actor_display_name: 'Rafael Lima',
  tenant_id: '0190f0a1-0000-7000-8000-00000000000a',
  support_session_id: null,
  target_type: 'support_session',
  target_id: '0190f0a1-0000-7000-8000-0000000000f1',
  justification: 'Chamado #48207',
  ip: '203.0.113.0',
  request_id: '0190f0a1-0000-7000-8000-0000000000c1',
  correlation_id: '0190f0a1-0000-7000-8000-0000000000c2',
  source_domain: 'identity',
  details: {},
  hash: 'ab'.repeat(32),
  ...o,
});
const QID = '0190f0a1-0000-7000-8000-0000000000d1';

async function mockApi(page: Page, state: { searches: URLSearchParams[]; exports: unknown[]; ready: boolean }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/admin/me') return route.fulfill({ json: { account_id: QID, display_name: 'Bruno SRE', email: 'sre@exemplo.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true } });
    if (url.pathname === '/v1/admin/audit/records') {
      state.searches.push(url.searchParams);
      if (url.searchParams.get('cursor')) return route.fulfill({ json: { ingested_until: '2026-11-23T21:00:05.000Z', next_cursor: null, items: [item(1, { action: 'flag.update', category: 'management' })] } });
      const financial = url.searchParams.get('category') === 'financial';
      return route.fulfill({ json: { ingested_until: '2026-11-23T21:00:05.000Z', next_cursor: financial ? null : '2', items: financial ? [item(3, { action: 'payment.refund', category: 'financial', result: 'denied' })] : [item(2)] } });
    }
    if (url.pathname === '/v1/admin/audit/exports') {
      state.exports.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { query_id: QID, kind: 'export', status: 'pending', created_at: '2026-11-23T21:00:00.000Z', expires_at: '2026-11-24T21:00:00.000Z', result_url: null, record_count: null } });
    }
    if (url.pathname === '/v1/admin/audit/queries')
      return route.fulfill({ json: { items: state.exports.length ? [{ query_id: QID, kind: 'export', status: state.ready ? 'ready' : 'pending', created_at: '2026-11-23T21:00:00.000Z', expires_at: '2026-11-24T21:00:00.000Z', result_url: state.ready ? `/v1/admin/audit/exports/${QID}/download` : null, record_count: 2 }] : [] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-23T12:00:00.000Z', checks: [] } });
  });
}

test('G10: pesquisa, filtro por categoria, paginação e "atualizado até"', async ({ page }) => {
  const state = { searches: [] as URLSearchParams[], exports: [] as unknown[], ready: false };
  await mockApi(page, state);
  await page.goto('/audit');
  await expect(page.locator('[data-screen-code="G10"]')).toBeVisible();
  await expect(page.getByTestId('audit-row')).toHaveCount(1);
  await expect(page.getByTestId('ingested-until')).toContainText('Atualizado até');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Carregar mais' }).click();
  await expect(page.getByTestId('audit-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Financeiro' }).click();
  await expect(page.getByText('payment.refund')).toBeVisible();
  expect(state.searches.at(-1)?.get('category')).toBe('financial');
});

test('G10: exportar exige justificativa e aparece em Consultas', async ({ page }) => {
  const state = { searches: [] as URLSearchParams[], exports: [] as unknown[], ready: false };
  await mockApi(page, state);
  await page.goto('/audit');
  await page.getByRole('button', { name: 'Exportar' }).click();
  const confirm = page.getByRole('button', { name: 'Exportar com prova de integridade' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Justificativa da exportação').fill('Auditoria interna do trimestre');
  await confirm.click();
  await expect(page.getByText(/Exportação pedida/)).toBeVisible();
  expect(state.exports[0]).toMatchObject({ justification: 'Auditoria interna do trimestre' });
  await expect(page.getByTestId('audit-query')).toContainText('em preparo');
  await expectNoA11yViolations(page);
});

import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T044 — trilha do próprio tenant no painel (REQ-AUD-027): filtros, só suporte e axe. API simulada. */
const row = (seq: number, support: boolean) => ({
  seq,
  audit_id: `0190f0a1-0000-7000-8000-${String(seq).padStart(12, '0')}`,
  occurred_at: '2026-11-23T20:52:00.000Z',
  category: support ? 'support' : 'tenant_admin',
  action: support ? 'schedule.others.view' : 'team.invite',
  result: 'allowed',
  actor_id: '0190f0a1-0000-7000-8000-0000000000a1',
  actor_profile: support ? 'support' : 'owner',
  actor_display_name: support ? null : 'Marina Costa',
  tenant_id: '0190f0a1-0000-7000-8000-00000000000a',
  support_session_id: support ? '0190f0a1-0000-7000-8000-0000000000f1' : null,
  target_type: null,
  target_id: null,
  justification: null,
  ip: '203.0.113.0',
  request_id: '0190f0a1-0000-7000-8000-0000000000c1',
  correlation_id: '0190f0a1-0000-7000-8000-0000000000c2',
  source_domain: 'gateway',
  details: {},
  hash: 'ab'.repeat(32),
});

async function mockApi(page: Page, seen: URLSearchParams[]) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/tenant/audit/records') {
      seen.push(url.searchParams);
      const only = url.searchParams.get('support_only') === 'true';
      return route.fulfill({ json: { ingested_until: null, next_cursor: null, items: only ? [row(2, true)] : [row(1, false), row(2, true)] } });
    }
    if (url.pathname === '/v1/tenant/support-sessions/active') return route.fulfill({ json: { session: null } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-23T12:00:00.000Z', checks: [] } });
  });
}

test('trilha do tenant: equipe e suporte da Koovela; filtro só suporte', async ({ page }) => {
  const seen: URLSearchParams[] = [];
  await mockApi(page, seen);
  await page.goto('/settings/audit');
  await expect(page.locator('[data-screen-code="P26-audit"]')).toBeVisible();
  await expect(page.getByTestId('tenant-audit-row')).toHaveCount(2);
  await expect(page.getByText('Suporte Koovela')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByLabel('Só sessões de suporte').check();
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page.getByTestId('tenant-audit-row')).toHaveCount(1);
  expect(seen.at(-1)?.get('support_only')).toBe('true');
  expect(seen.every((p) => !p.has('tenant_id'))).toBe(true);
});

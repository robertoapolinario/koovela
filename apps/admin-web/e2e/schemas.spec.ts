import { expect, test, type Page, type Request } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T070 — G03 · Provisionamento e migração de schema (spec 002; quickstart §6): filtros por estado e
 * versão, detalhe de falha sem dado de negócio, reprocessamento com justificativa e confirmação, e
 * WCAG 2.1 AA. A API de operação é simulada (contrato packages/contracts/openapi/tenancy.openapi.yaml).
 */
const RUN = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e2a';
const OK = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const PENDING = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e20';
const tenant = (id: string, state: string, version: number, failures = 0) => ({
  tenant_id: id,
  state,
  state_reason: state === 'migration_pending' ? 'migration_failed' : null,
  synthetic: true,
  domain_versions: { catalog: version },
  pending_failures: failures,
  created_at: '2026-11-28T10:00:00.000Z',
  last_migrated_at: '2026-11-28T11:00:00.000Z',
});

async function mockApi(page: Page) {
  const lists: URLSearchParams[] = [];
  const actions: Request[] = [];
  await page.route('**/v1/admin/tenancy/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/v1/admin/tenancy/tenants') {
      lists.push(url.searchParams);
      const state = url.searchParams.get('state');
      const below = Number(url.searchParams.get('version_below') ?? 0);
      const all = [tenant(OK, 'active', 2), tenant(PENDING, 'migration_pending', 1, 1)];
      return json({ items: all.filter((t) => (!state || t.state === state) && (!below || t.domain_versions.catalog < below)), next_cursor: null });
    }
    if (url.pathname === '/v1/admin/tenancy/migration-runs') {
      return json({ items: [{ run_id: RUN, kind: 'apply', status: 'completed_with_failures', target: { catalog: 2 }, canary_size: 1, succeeded: 49, failed: 1, pending: 0, eta_seconds: null, started_at: '2026-11-28T10:00:00.000Z', finished_at: '2026-11-28T10:20:00.000Z' }] });
    }
    if (url.pathname === `/v1/admin/tenancy/migration-runs/${RUN}/failures`) {
      return json({ items: [{ tenant_id: PENDING, domain: 'catalog', version: 2, error_code: 'er_dup_entry', error_detail: 'migration=catalog/0002_note; phase=expand; errno=1062; sqlstate=23000' }] });
    }
    if (url.pathname === '/v1/admin/tenancy/actions') {
      actions.push(req);
      return json({ action_id: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eff', status: 'accepted' }, 202);
    }
    return json({ code: 'platform.not_found' }, 404);
  });
  return { lists, actions };
}

test('lista com estado, versão por domínio e falhas; filtros por estado e por versão', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/schemas');
  await expect(page.getByRole('heading', { level: 1, name: 'Schemas por tenant' })).toBeVisible();
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText('catalog@1');
  await expect(rows.nth(1)).toContainText('Migração pendente');

  await page.getByRole('button', { name: 'Migração pendente' }).click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Migração pendente' })).toHaveAttribute('aria-pressed', 'true');
  expect(api.lists.at(-1)?.get('state')).toBe('migration_pending');

  await page.getByRole('button', { name: 'Todos' }).click();
  await page.getByLabel('Domínio').fill('catalog');
  await page.getByLabel('Versão abaixo de').fill('2');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('data-tenant-id', PENDING);
  expect(api.lists.at(-1)?.get('domain')).toBe('catalog');
  expect(api.lists.at(-1)?.get('version_below')).toBe('2');
});

test('detalhe de falha mostra só código e posição, sem dado de negócio', async ({ page }) => {
  await mockApi(page);
  await page.goto('/schemas');
  await expect(page.getByRole('heading', { level: 2, name: /Última execução/ })).toContainText('concluída com falhas');
  await page.getByText('Falhas da execução').click();
  const detail = page.locator('.g03-failures li');
  await expect(detail).toHaveCount(1);
  await expect(detail).toContainText('er_dup_entry');
  await expect(detail).toContainText('migration=catalog/0002_note');
  await expect(detail).not.toContainText(/Duplicate entry|[^\s@]+@[^\s@]+\.[a-z]{2,}|\d{3}\.\d{3}\.\d{3}-\d{2}/);
});

test('reprocessar exige justificativa e confirmação; envia a ação com Idempotency-Key', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/schemas');
  await page.getByRole('button', { name: 'Reprocessar falhas' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reprocessar' });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole('button', { name: 'Confirmar' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Justificativa/).fill('causa corrigida, reprocessar o tenant');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Confirmo a ação e a justificativa acima').check();
  await expectNoA11yViolations(page);
  await confirm.click();
  await expect(dialog.getByRole('status')).toHaveText('Ação registrada (accepted).');
  expect(api.actions).toHaveLength(1);
  expect(api.actions[0]?.postDataJSON()).toEqual({ action: 'reprocess', run_id: RUN, justification: 'causa corrigida, reprocessar o tenant' });
  expect(api.actions[0]?.headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('G03 sem violações WCAG 2.1 AA', async ({ page }) => {
  await mockApi(page);
  await page.goto('/schemas');
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await expectNoA11yViolations(page);
});

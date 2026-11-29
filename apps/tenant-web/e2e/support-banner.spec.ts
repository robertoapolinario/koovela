import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T071 — faixa de sessão de suporte visível durante a sessão, lista com as ações e encerramento pela
 * Proprietária (SC-005). API simulada.
 */
const SS = '0190f0a1-0000-7000-8000-0000000000f1';
const session = (open: boolean) => ({
  support_session_id: SS,
  agent_name: 'Rafael Lima',
  justification: 'Chamado 48213: comissão diverge da prévia',
  ticket_ref: '48213',
  started_at: '2026-11-28T12:00:00.000Z',
  expires_at: '2099-11-28T12:30:00.000Z',
  ended_at: open ? null : '2026-11-28T12:10:00.000Z',
  end_reason: open ? null : 'tenant',
  read_only: true,
  actions: [
    { action: 'schedule.others.view', result: 'allowed', occurred_at: '2026-11-28T12:02:00.000Z' },
    { action: 'payment.refund', result: 'denied', occurred_at: '2026-11-28T12:03:00.000Z' },
  ],
});

async function mockApi(page: Page, state: { open: boolean; ended: string[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/tenant/support-sessions/active') return route.fulfill({ json: { session: state.open ? session(true) : null } });
    if (url.pathname === '/v1/tenant/support-sessions') return route.fulfill({ json: { sessions: [session(state.open)] } });
    if (url.pathname.endsWith('/end')) {
      state.ended.push(url.pathname);
      state.open = false;
      return route.fulfill({ status: 204, body: '' });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

test('faixa durante a sessão em todo o painel; lista com ações; a Proprietária encerra e a faixa some', async ({ page }) => {
  const state = { open: true, ended: [] as string[] };
  await mockApi(page, state);
  await page.goto('/agenda');
  await expect(page.getByTestId('support-banner')).toContainText('O suporte da Koovela (Rafael Lima) está acessando o painel');
  await expect(page.getByTestId('support-banner')).toContainText('Somente leitura.');
  await expectNoA11yViolations(page);
  await page.getByRole('link', { name: 'Ver e encerrar' }).click();
  await expect(page.locator('[data-screen-code="P26"]')).toBeVisible();
  await expect(page.getByText('Chamado 48213: comissão diverge da prévia')).toBeVisible();
  await page.getByText('2 ações').click();
  await expect(page.getByText(/payment\.refund · denied/)).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Encerrar agora' }).click();
  await expect(page.getByText('Sessão encerrada.')).toBeVisible();
  expect(state.ended).toEqual([`/v1/tenant/support-sessions/${SS}/end`]);
  await page.goto('/agenda');
  await expect(page.locator('[data-screen-code]').first()).toBeVisible();
  await expect(page.getByTestId('support-banner')).toHaveCount(0);
});

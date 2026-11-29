import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T082 — W20 (Figma 50:980): aparelhos conectados e excluir conta em até 3 cliques (SC-008). */
const ME = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const S2 = '0190f0a1-0000-7000-8000-0000000000d2';

async function mockApi(page: Page, state: { future: boolean; deletions: unknown[]; revoked: string[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === '/v1/consumer/me') return route.fulfill({ json: { consumer_id: ME, name: 'Ana Souza', phone_masked: '+55 11 9****-4321', email: 'ana@exemplo.com.br', email_verified: true, cpf_masked: '***.456.789-**', birth_date: '1992-03-14', profile_stage: 2 } });
    if (url.pathname === '/v1/me/sessions')
      return route.fulfill({ json: { items: [{ session_id: ME, surface: 'consumer_web', device_name: 'Chrome', country: 'BR', last_used_at: '2026-11-28T12:00:00Z', current: true }, { session_id: S2, surface: 'consumer_app', device_name: 'iPhone', country: 'BR', last_used_at: '2026-11-20T12:00:00Z', current: false }] } });
    if (url.pathname.startsWith('/v1/me/sessions/') && method === 'DELETE') {
      state.revoked.push(url.pathname.split('/').at(-1) as string);
      return route.fulfill({ status: 204 });
    }
    if (url.pathname === '/v1/consumer/me/deletion/otp') return route.fulfill({ status: 202, json: { challenge_id: C, resend_after_seconds: 60 } });
    if (url.pathname === '/v1/consumer/me/deletion') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.deletions.push(body);
      if (state.future && !body.acknowledge_future_appointments) return route.fulfill({ status: 409, contentType: 'application/problem+json', json: { type: 'about:blank', title: 'x', status: 409, code: 'identity.future_appointments', detail: 'Você tem 1 agendamento(s) futuro(s).' } });
      return route.fulfill({ status: 202 });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
}

test('W20: dados, aparelhos conectados e encerrar outro aparelho', async ({ page }) => {
  const state = { future: false, deletions: [] as unknown[], revoked: [] as string[] };
  await mockApi(page, state);
  await page.goto('/profile');
  await expect(page.locator('[data-screen-code="W20"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ana Souza' })).toBeVisible();
  await expect(page.getByTestId('device')).toHaveCount(2);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Encerrar' }).click();
  await expect(page.getByText('Sessão encerrada.')).toBeVisible();
  expect(state.revoked).toEqual([S2]);
});

test('W20: excluir conta com código e aviso de agendamentos futuros', async ({ page }) => {
  const state = { future: true, deletions: [] as unknown[], revoked: [] as string[] };
  await mockApi(page, state);
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Excluir minha conta' }).click();
  const region = page.getByRole('region', { name: 'Excluir minha conta' });
  await expect(region).toBeVisible();
  await region.getByRole('textbox').first().fill('123456');
  await page.getByRole('button', { name: 'Excluir conta' }).click();
  await expect(page.getByRole('button', { name: 'Excluir mesmo assim' })).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Excluir mesmo assim' }).click();
  await expect(page).not.toHaveURL(/\/profile/);
  expect(state.deletions).toEqual([{ challenge_id: C, code: '123456' }, { challenge_id: C, code: '123456', acknowledge_future_appointments: true }]);
});

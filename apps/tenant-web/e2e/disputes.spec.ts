import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const D1 = '01950000-0000-7000-8000-0000000000d1';
const D2 = '01950000-0000-7000-8000-0000000000d2';

async function mockDisputesApi(page: Page) {
  const items = [
    {
      dispute_id: D1,
      fee_id: '01950000-0000-7000-8000-0000000000f1',
      appointment_id: '01950000-0000-7000-8000-0000000000a1',
      branch_id: BR,
      kind: 'fee',
      text: 'Cancelei dentro do prazo',
      opened_at: '2026-12-20T12:00:00.000Z',
      due_at: '2026-12-27T12:00:00.000Z',
      state: 'open',
      response: null as string | null,
    },
    {
      dispute_id: D2,
      fee_id: null,
      appointment_id: '01950000-0000-7000-8000-0000000000a2',
      branch_id: BR,
      kind: 'not_served',
      text: 'Esperei 40 minutos',
      opened_at: '2026-12-21T12:00:00.000Z',
      due_at: '2026-12-28T12:00:00.000Z',
      state: 'open',
      response: null as string | null,
    },
  ];

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    if (key === 'GET /v1/tenant/businesses') {
      return route.fulfill({
        json: { items: [{ business_id: B, name: 'Salão Ágata', slug: 'salao-agata', vertical_code: 'hair', price_display: 'public', state: 'published' }] },
      });
    }
    if (key === 'GET /v1/tenant/branches') {
      return route.fulfill({
        json: { items: [{ branch_id: BR, business_id: B, name: 'Unidade Centro', slug: 'centro', state: 'active', timezone: 'America/Sao_Paulo' }] },
      });
    }
    if (key === 'GET /v1/tenant/disputes') {
      return route.fulfill({ json: { items } });
    }
    if (key === `POST /v1/tenant/disputes/${D1}/decide`) {
      const body = req.postDataJSON() as { decision: string; response: string };
      items[0]!.state = body.decision === 'accept' ? 'accepted' : 'rejected';
      items[0]!.response = body.response;
      return route.fulfill({ json: { dispute_id: D1, state: items[0]!.state } });
    }
    if (key === `POST /v1/tenant/disputes/${D2}/decide`) {
      const body = req.postDataJSON() as { decision: string; response: string };
      items[1]!.state = body.decision === 'accept' ? 'accepted' : 'rejected';
      items[1]!.response = body.response;
      return route.fulfill({ json: { dispute_id: D2, state: items[1]!.state } });
    }
    return route.fulfill({ status: 200, json: { status: 'ok', flags: {} } });
  });
}

test('P37: lista contestações, aceita uma, recusa outra com resposta e passa axe AA', async ({ page }) => {
  await mockDisputesApi(page);

  await page.goto('/settings/disputes');
  await expect(page.locator('[data-screen-code="P37"]')).toBeVisible();
  await expect(page.getByTestId('disputes-table')).toContainText('Cancelei dentro do prazo');
  await expect(page.getByTestId('disputes-table')).toContainText('Esperei 40 minutos');
  await expectNoA11yViolations(page);

  // Aceita a primeira contestação.
  await page.getByTestId(`dispute-row-${D1}`).getByRole('button', { name: 'Aceitar' }).click();
  await expect(page.getByText('Contestação aceita e multa revertida.')).toBeVisible();
  await expect(page.getByTestId(`dispute-row-${D1}`)).toContainText('Aceita');

  // Recusa a segunda com resposta obrigatória.
  await page.getByTestId(`dispute-row-${D2}`).getByRole('button', { name: 'Recusar' }).click();
  await page.getByTestId('dispute-reject-input').fill('Check-in registrado no horário.');
  await page.getByRole('button', { name: 'Confirmar recusa' }).click();
  await expect(page.getByText('Contestação recusada.')).toBeVisible();
  await expect(page.getByTestId(`dispute-row-${D2}`)).toContainText('Recusada');
});

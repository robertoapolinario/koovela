import { expect, test, type Page } from '@playwright/test';

const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';

async function mockApi(page: Page, onAgendaRequest: () => void) {
  let state = 'CONFIRMADO';
  const appt = () => ({
    appointment_id: APPT,
    business_id: B,
    branch_id: BR,
    item_kind: 'service',
    item_id: SV,
    state,
    business: { name: 'Salão Ágata', slug: 'salao-agata' },
    branch: { name: 'Unidade Centro', address_full: 'Rua Augusta, 500', neighborhood: 'Centro', geo_point: null },
    service_name: 'Corte Feminino',
    professional: { professional_id: PRO, display_name: 'Camila Manicure' },
    start_at: '2026-08-10T14:00:00.000Z',
    end_at: '2026-08-10T14:45:00.000Z',
    timezone: 'America/Sao_Paulo',
    price: { amount_cents: 8000, currency: 'BRL' },
    allowed_actions: [],
    consumer_id: '01950000-0000-7000-8000-000000000077',
    consumer_display_name: 'Maria Clara',
    origin: 'manual',
    channel: 'staff_panel',
    consumer_chose_professional: true,
    note: 'Nota confidencial da filial',
  });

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
    if (key === 'GET /v1/tenant/agenda') {
      onAgendaRequest();
      return route.fulfill({
        json: {
          branch_id: BR,
          view: 'day',
          date: '2026-08-10',
          timezone: 'America/Sao_Paulo',
          professionals: [{ professional_id: PRO, display_name: 'Camila Manicure' }],
          appointments: [appt()],
          free_starts: [],
          time_offs: [],
        },
      });
    }
    if (key === `GET /v1/tenant/appointments/${APPT}/history`) {
      return route.fulfill({ json: { appointment_id: APPT, transitions: [] } });
    }
    if (key === `POST /v1/tenant/appointments/${APPT}/check-in`) {
      state = 'EM_ATENDIMENTO';
      return route.fulfill({ json: appt() });
    }
    if (key === 'GET /v1/tenant/agenda/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
    }
    return route.fulfill({ status: 200, json: { items: [], flags: {} } });
  });
}

test('P04 aberto por 10s não repete GET /v1/tenant/agenda e atualiza após check-in', async ({ page }) => {
  let agendaRequests = 0;
  await mockApi(page, () => {
    agendaRequests += 1;
  });

  await page.goto('/agenda');
  await expect(page.getByTestId('agenda-item')).toContainText('Maria Clara');

  await page.getByRole('button', { name: 'Gerenciar' }).click();
  await expect(page.getByTestId('p04-detail')).toBeVisible();

  // Zera o contador após abrir o detalhe e aguarda 10 s: não deve haver nova consulta.
  agendaRequests = 0;
  await page.waitForTimeout(10_000);
  expect(agendaRequests).toBe(0);

  // Após uma ação, o detalhe deve atualizar com o novo estado vindo de uma única recarga.
  await page.getByRole('button', { name: 'Check-in' }).click();
  await expect(page.getByTestId('p04-detail')).toContainText('EM_ATENDIMENTO');
  await expect(page.getByRole('button', { name: 'Finalizar (check-out)' })).toBeVisible();
  expect(agendaRequests).toBe(1);
});

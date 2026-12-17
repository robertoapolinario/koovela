import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P03/P04 · Vez de série na agenda (Spec 013 US3, T026): remarcar pede o alcance antes. API simulada. */
const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const SERIES = '01950000-0000-7000-8000-000000000055';

async function mockTenantAgendaApi(page: Page, sent: unknown[]) {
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
    if (key === 'GET /v1/tenant/catalog/services') {
      return route.fulfill({ json: { items: [{ service_id: SV, name: 'Corte Feminino' }], next_cursor: null } });
    }
    if (key === 'GET /v1/tenant/professionals') {
      return route.fulfill({ json: { items: [{ professional_id: PRO, display_name: 'Camila Manicure' }], next_cursor: null } });
    }
    if (key === 'GET /v1/tenant/agenda') {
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
    if (key === `POST /v1/tenant/appointments/${APPT}/check-out`) {
      state = 'CONCLUIDO';
      return route.fulfill({ json: appt() });
    }
    if (key === 'GET /v1/tenant/series') {
      return route.fulfill({
        json: { items: [{ series_id: SERIES, state: 'active', rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' }, occurrences: [{ sequence: 2, planned_start: '2026-08-10T14:00:00.000Z', state: 'materialized', appointment_id: APPT, alternatives: [], conflict_deadline: null }] }] },
      });
    }
    if (key === `POST /v1/series/${SERIES}/occurrences/2/reschedule`) {
      sent.push(req.postDataJSON());
      return route.fulfill({ json: { series_id: SERIES, state: 'active', occurrences: [] } });
    }
    if (key === 'GET /v1/tenant/clients/search') {
      return route.fulfill({ json: { items: [] } });
    }
    if (key === 'POST /v1/tenant/appointments') {
      return route.fulfill({ status: 201, json: appt() });
    }
    if (key === 'GET /v1/tenant/agenda/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
    }
    if (key === 'GET /v1/pro/agenda') {
      return route.fulfill({ json: { professional_id: PRO, synced_at: new Date().toISOString(), items: [appt()] } });
    }
    return route.fulfill({ status: 200, json: { status: 'ok', version: 'e2e', checked_at: '2026-12-07T00:00:00.000Z', checks: [], flags: {} } });
  });
}

test('P04 numa vez de série: remarcar abre o alcance e envia "esta e as próximas" sem tocar no horário próprio, com axe AA', async ({ page }) => {
  const sent: unknown[] = [];
  await mockTenantAgendaApi(page, sent);

  await page.goto('/agenda');
  await page.getByRole('button', { name: 'Gerenciar' }).click();
  await expect(page.getByTestId('p04-detail')).toBeVisible();
  await expect(page.getByTestId('agenda-repeat')).toHaveCount(0);
  await page.getByLabel('Novo horário').fill('2026-08-10T15:00');
  await page.getByRole('button', { name: 'Remarcar' }).click();

  const dialog = page.getByTestId('series-scope-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Só esta')).toBeChecked();
  await dialog.getByLabel('Esta e as próximas').check();
  await expect(dialog.getByLabel('Manter as vezes que já têm horário próprio')).toBeChecked();
  await expectNoA11yViolations(page);
  await page.getByTestId('series-scope-confirm').click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ scope: 'this_and_following', keep_own_time_occurrences: true });
  expect(typeof (sent[0] as { start?: unknown }).start).toBe('string');
});

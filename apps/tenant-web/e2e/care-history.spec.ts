import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

// Autor do alerta, anotações anteriores e ficha (spec 020 US2, US3 e US5; Figma 213:1942, 214:10883 e 214:11063).
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, BR, PRO, ANA, APPT, ALERT] = [11, 12, 21, 55, 91, 94].map(id) as [string, string, string, string, string, string];

const note = (n: number, over: object) => ({
  note_id: id(n), business_id: BIZ, branch_id: BR, appointment_id: id(n), holder_consumer_id: ANA, author_professional_id: PRO, template_id: null, state: 'closed', body: `Anotação ${n}`, version_count: 1, saved_at: '2026-10-14T15:00:00.000Z', editable_until: '2026-10-15T15:00:00.000Z', photos: [], addenda: [], ...over,
});
const appointment = { appointment_id: APPT, business_id: BIZ, branch_id: BR, state: 'EM_ATENDIMENTO', service_name: 'Corte', professional: { professional_id: PRO, display_name: 'Júlia Ramos' }, start_at: '2026-12-28T12:00:00.000Z', end_at: '2026-12-28T12:40:00.000Z', timezone: 'America/Sao_Paulo', consumer_id: ANA, consumer_display_name: 'Ana', note: null, allowed_actions: [] };

async function api(page: Page) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    switch (`${req.method()} ${new URL(req.url()).pathname}`) {
      case 'GET /v1/flags':
        return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': true } } });
      case 'GET /v1/tenant/businesses':
        return route.fulfill({ json: { items: [{ business_id: BIZ, name: 'Salão Luz', slug: 'salao-luz', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
      case 'GET /v1/tenant/branches':
        return route.fulfill({ json: { items: [{ branch_id: BR, business_id: BIZ, name: 'Matriz', slug: 'matriz', state: 'active', timezone: 'America/Sao_Paulo' }] } });
      case 'GET /v1/tenant/agenda':
        return route.fulfill({ json: { branch_id: BR, view: 'day', date: '2026-12-28', timezone: 'America/Sao_Paulo', professionals: [{ professional_id: PRO, display_name: 'Júlia Ramos' }], appointments: [appointment], free_starts: [], blocks: [] } });
      case `GET /v1/tenant/appointments/${APPT}/history`:
        return route.fulfill({ json: { appointment_id: APPT, transitions: [] } });
      case 'GET /v1/pro/agenda':
        return route.fulfill({ json: { professional_id: PRO, synced_at: '2026-12-28T12:00:00.000Z', items: [appointment] } });
      case 'GET /v1/tenant/care/consent-requests':
        return route.fulfill({ json: { business_id: BIZ, consumer_id: ANA, state: 'granted', notes_enabled: true, has_document: true, text_version: '1' } });
      case `GET /v1/tenant/consumers/${ANA}/care-alerts`:
        return route.fulfill({ json: { has_active_alert: true, items: [{ alert_id: ALERT, consumer_id: ANA, business_id: BIZ, author_id: PRO, author_name: 'Bia Lopes', body: 'Alergia a amônia', state: 'active', created_at: '2026-10-14T15:00:00.000Z' }] } });
      case `GET /v1/tenant/consumers/${ANA}/care-notes`:
        return route.fulfill({ json: { items: [note(71, { is_author: true, saved_at: '2026-11-14T15:00:00.000Z' }), note(72, { is_author: false, author_name: 'Bia Lopes' }), note(73, { is_author: false, author_name: 'Bia Lopes' })] } });
      case `GET /v1/tenant/consumers/${ANA}/record`:
        return route.fulfill({
          json: { business_id: BIZ, consumer_id: ANA, health: false, display_name: 'Ana Souza', phone: null, phone_masked: '+55 11 9****-4321', email: null, preferred_name: null, preferred_professional_id: null, operational_note: null, tags: [], summary: { last_visit_at: null, visits_12m: 0, spend_12m_cents: null, no_shows_12m: 0, active_series: 0, package_balances: 0, reviews_count: 0, has_active_alert: true }, history: [] },
        });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });
}

test('KD2: autor do alerta e anotações anteriores, da mais recente à mais antiga (axe AA)', async ({ page }) => {
  await api(page);
  await page.goto('/pro');
  await page.getByRole('button', { name: 'Ver detalhes' }).click();
  await expect(page.getByTestId('care-alert-banner')).toContainText('Alerta de Bia Lopes em 14/10/2026');
  const previous = page.getByTestId('kd2-previous-notes');
  await expect(previous.getByRole('listitem')).toHaveCount(2);
  await expect(previous.getByRole('listitem').first()).toContainText('14/11/2026 · sua anotação');
  await expect(previous.getByRole('listitem').nth(1)).toContainText('14/10/2026 · Bia Lopes');
  await previous.getByRole('button', { name: 'Ver todas' }).click();
  await expect(previous.getByRole('listitem')).toHaveCount(3);
  await expectNoA11yViolations(page);
});

test('P09: permissão em vigor, autor do alerta e aviso de auditoria nas anotações (axe AA)', async ({ page }) => {
  await api(page);
  await page.goto(`/clients/${ANA}`);
  await expect(page.getByTestId('p09-notes-allowed')).toHaveText('Anotações permitidas');
  await expect(page.getByTestId('care-alert-banner')).toContainText('Alerta de Bia Lopes em 14/10/2026');
  await page.getByRole('tab', { name: 'Anotações' }).click();
  await expect(page.getByText('Conteúdo sensível e criptografado. Cada abertura fica registrada na auditoria.')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('P03: a agenda mostra só o indicativo do alerta e abre a ficha', async ({ page }) => {
  await api(page);
  await page.goto('/agenda');
  await page.getByRole('button', { name: 'Gerenciar' }).click();
  await expect(page.getByTestId('care-alert-hint')).toBeVisible();
  await expect(page.getByText('Alergia a amônia')).toHaveCount(0);
  await page.getByTestId('p03-open-record').click();
  await expect(page).toHaveURL(new RegExp(`/clients/${ANA}$`));
});

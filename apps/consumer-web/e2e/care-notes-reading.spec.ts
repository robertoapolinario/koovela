import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

// Leitura das anotações pelo consumidor (spec 020 US4; Figma W06 211:2012 e W32 211:2141).
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, PRO, APPT, OTHER] = [11, 21, 91, 92].map(id) as [string, string, string, string];

const note = (appointment_id: string, body: string) => ({
  note_id: appointment_id, business_id: BIZ, branch_id: BIZ, appointment_id, holder_consumer_id: PRO, author_professional_id: PRO, author_name: 'Júlia Ramos', template_id: null, state: 'closed', body, version_count: 1,
  saved_at: '2026-11-27T14:42:00.000Z', editable_until: '2026-11-28T14:42:00.000Z', photos: [],
  addenda: [{ addendum_id: id(95), note_id: appointment_id, author_id: PRO, author_name: 'Júlia Ramos', body: 'Usada máscara de reconstrução.', created_at: '2026-11-29T14:00:00.000Z' }],
});

async function api(page: Page, flag = true) {
  const reads: string[] = [];
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case '/v1/flags':
        return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': flag } } });
      case `/v1/consumer/appointments/${APPT}`:
        return route.fulfill({
          json: {
            appointment_id: APPT, business_id: BIZ, item_kind: 'service', state: 'CONCLUIDO', business: { name: 'Studio Bela', slug: 'studio-bela' }, branch: { name: 'Pinheiros', address_full: null }, service_name: 'Corte + Escova',
            professional: { professional_id: PRO, display_name: 'Júlia Ramos' }, start_at: '2026-11-27T13:00:00.000Z', end_at: '2026-11-27T14:30:00.000Z', timezone: 'America/Sao_Paulo', price: { amount_cents: 8000, currency: 'BRL' }, allowed_actions: [], policy_consequences: null,
          },
        });
      case '/v1/consumer/care-notes':
        reads.push(url.search);
        return route.fulfill({ json: { items: [note(APPT, 'Cabelo sensibilizado nas pontas.'), note(OTHER, 'Outro atendimento.')] } });
      case '/v1/consumer/care-consents':
        return route.fulfill({ json: { items: [{ business_id: BIZ, business_name: 'Studio Bela', state: 'granted', text_version: '1', consent_text: 'Texto', requires_reconsent: false, granted_at: '2026-12-01T11:00:00.000Z' }] } });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });
  return reads;
}

test('W06: o atendimento concluído mostra só a anotação dele, com autor, data e adendo (axe AA)', async ({ page }) => {
  const reads = await api(page);
  await page.goto(`/appointments/${APPT}`);
  const notes = page.getByTestId('w06-care-notes');
  await expect(notes).toContainText('Anotação da profissional');
  await expect(notes).toContainText(/Júlia Ramos · 27\/11\/2026/);
  await expect(notes).toContainText('Adendo de 29/11/2026 · Júlia Ramos');
  await expect(notes).toContainText('Só você e a equipe autorizada leem estas anotações.');
  await expect(page.getByText('Outro atendimento.')).toHaveCount(0);
  expect(reads[0]).toBe(`?business_id=${BIZ}`);
  await expectNoA11yViolations(page);
});

test('W32: "Ver anotações" abre as do negócio (axe AA)', async ({ page }) => {
  const reads = await api(page);
  await page.goto('/perfil/anotacoes');
  await page.getByTestId(`notes-${BIZ}`).click();
  await expect(page.getByTestId('w06-note-card')).toHaveCount(2);
  expect(reads[0]).toBe(`?business_id=${BIZ}`);
  await expectNoA11yViolations(page);
});

test('com a função desligada, nada é lido nem mostrado', async ({ page }) => {
  const reads = await api(page, false);
  await page.goto(`/appointments/${APPT}`);
  await expect(page.getByRole('heading', { name: 'Corte + Escova' })).toBeVisible();
  await page.goto('/historico/anotacoes');
  await expect(page.locator('[data-screen-code="W06"]')).toBeVisible();
  expect(reads).toHaveLength(0);
});

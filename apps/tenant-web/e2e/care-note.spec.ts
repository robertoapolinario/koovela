import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

// KD2 pela agenda do Colaborador (spec 020 US1 a US3; Figma 213:1942 e 213:2060).
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, BR, PRO, CONSUMER, APPT, NOTE, REQ, PHOTO, ALERT] = [11, 12, 21, 55, 91, 92, 77, 93, 94].map(id) as [string, string, string, string, string, string, string, string, string];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Call {
  readonly key: string;
  readonly body: Record<string, unknown>;
}

async function mockApi(page: Page, opts: { readonly consent: 'granted' | null; readonly flag?: boolean; readonly alertFails?: boolean }) {
  const calls: Call[] = [];
  let consent: string | null = opts.consent;
  let alerts: unknown[] = [];
  let alertFails = opts.alertFails ?? false;
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;
    calls.push({ key, body });
    switch (key) {
      case 'GET /v1/flags':
        return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': opts.flag ?? true } } });
      case 'GET /v1/pro/agenda':
        return route.fulfill({
          json: {
            professional_id: PRO,
            synced_at: '2026-12-28T12:00:00.000Z',
            items: [{ appointment_id: APPT, business_id: BIZ, branch_id: BR, state: 'EM_ATENDIMENTO', service_name: 'Corte', start_at: '2026-12-28T12:00:00.000Z', end_at: '2026-12-28T12:40:00.000Z', timezone: 'America/Sao_Paulo', consumer_id: CONSUMER, consumer_display_name: 'Ana', note: null }],
          },
        });
      case 'GET /v1/tenant/care/consent-requests':
        return route.fulfill({ json: { business_id: BIZ, consumer_id: CONSUMER, state: consent, notes_enabled: true, has_document: true, text_version: '1' } });
      case 'POST /v1/tenant/care/consent-requests':
        return route.fulfill({ status: 202, json: { request_id: REQ, business_id: BIZ, consumer_id: CONSUMER, state: 'requested', channel: body.channel, text_version: '1', expires_at: '2027-01-04T10:00:00.000Z', phone_masked: '+55 11 9****-4321' } });
      case `POST /v1/tenant/care/consent-requests/${REQ}/otp`:
        consent = 'granted';
        return route.fulfill({ json: { consent_id: REQ, business_id: BIZ, state: 'granted', text_version: '1', channel: 'counter_otp', decided_at: '2026-12-28T12:10:00.000Z' } });
      case 'GET /v1/tenant/care/templates':
      case `GET /v1/tenant/consumers/${CONSUMER}/care-notes`:
        return route.fulfill({ json: { items: [] } });
      case `GET /v1/tenant/consumers/${CONSUMER}/care-alerts`:
        return route.fulfill({ json: { has_active_alert: alerts.length > 0, items: alerts } });
      case `POST /v1/tenant/appointments/${APPT}/care-note-photos`:
        return route.fulfill({ status: 201, json: { photo_id: PHOTO, content_type: 'image/png' } });
      case `POST /v1/tenant/appointments/${APPT}/care-notes`:
      case `PATCH /v1/tenant/care-notes/${NOTE}`:
        return route.fulfill({
          status: req.method() === 'POST' ? 201 : 200,
          json: { note_id: NOTE, business_id: BIZ, branch_id: BR, appointment_id: APPT, holder_consumer_id: CONSUMER, author_professional_id: PRO, template_id: null, state: 'saved', body: body.body, version_count: 1, saved_at: '2026-12-28T12:20:00.000Z', editable_until: '2026-12-29T12:20:00.000Z', photos: [{ photo_id: PHOTO, position: 1, content_type: 'image/png' }], addenda: [] },
        });
      case `POST /v1/tenant/consumers/${CONSUMER}/care-alerts`: {
        if (alertFails) {
          alertFails = false;
          return route.fulfill({ status: 503, json: { code: 'platform.unavailable' } });
        }
        const alert = { alert_id: ALERT, consumer_id: CONSUMER, business_id: BIZ, author_id: PRO, body: body.body, state: 'active', deactivated_by: null, deactivated_at: null, created_at: '2026-12-28T12:20:00.000Z' };
        alerts = [alert];
        return route.fulfill({ status: 201, json: alert });
      }
      default:
        return route.fulfill({ json: {} });
    }
  });
  return (key: string) => calls.filter((c) => c.key === key);
}

async function openDetail(page: Page) {
  await page.goto('/pro');
  await page.getByRole('button', { name: 'Ver detalhes' }).click();
  await expect(page.getByTestId('kd2-detail')).toBeVisible();
}

test('KD2: escreve com foto e alerta de cuidado a partir da agenda (axe AA)', async ({ page }) => {
  const of = await mockApi(page, { consent: 'granted' });
  await openDetail(page);
  await page.getByTestId('kd2-body-input').fill('Escova em temperatura média.');
  await page.getByTestId('kd2-photo-input').setInputFiles([
    { name: 'depois.png', mimeType: 'image/png', buffer: PNG },
    { name: 'grande.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) },
  ]);
  await expect(page.getByTestId('kd2-photo-count')).toHaveText('1 de 5 fotos');
  await expect(page.getByText('Cada foto pode ter até 5 MB, em JPG, PNG ou WebP.')).toBeVisible();
  await page.getByTestId('kd2-alert-toggle').click();
  await expect(page.getByTestId('kd2-save-btn')).toBeDisabled();
  await page.getByTestId('kd2-alert-input').fill('Alergia a amônia');
  await expectNoA11yViolations(page);
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-note-photos`)).toHaveLength(0);

  await page.getByTestId('kd2-save-btn').click();
  await expect(page.getByText('Anotação salva.')).toBeVisible();
  await expect(page.getByTestId('care-alert-text')).toHaveText('Alergia a amônia');
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-note-photos`)[0]?.body).toEqual({ content_base64: PNG.toString('base64'), content_type: 'image/png' });
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-notes`)[0]?.body).toEqual({ body: 'Escova em temperatura média.', photo_upload_ids: [PHOTO] });
  expect(of(`POST /v1/tenant/consumers/${CONSUMER}/care-alerts`)[0]?.body).toEqual({ body: 'Alergia a amônia', business_id: BIZ });
});

test('KD2: se só o alerta falhar, avisa e salvar de novo cria o alerta sem repetir a anotação', async ({ page }) => {
  const of = await mockApi(page, { consent: 'granted', alertFails: true });
  await openDetail(page);
  await page.getByTestId('kd2-body-input').fill('Tom 7.1');
  await page.getByTestId('kd2-alert-toggle').click();
  await page.getByTestId('kd2-alert-input').fill('Alergia');
  await page.getByTestId('kd2-save-btn').click();
  await expect(page.getByText('A anotação foi salva, mas o alerta não. Salve de novo para tentar outra vez.')).toBeVisible();
  await page.getByTestId('kd2-save-btn').click();
  await expect(page.getByTestId('care-alert-text')).toHaveText('Alergia');
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-notes`)).toHaveLength(1);
});

test('KD2 sem permissão: envia o pedido ao celular ou confirma por código (axe AA)', async ({ page }) => {
  const of = await mockApi(page, { consent: null });
  await openDetail(page);
  await expect(page.getByText('Ana ainda não permitiu anotações')).toBeVisible();
  await expect(page.getByTestId('kd2-body-input')).toHaveCount(0);
  await expectNoA11yViolations(page);
  await page.getByTestId('care-consent-send').click();
  await expect(page.getByText('Pedido enviado. Ana responde no próprio celular.')).toBeVisible();
  expect(of('POST /v1/tenant/care/consent-requests')[0]?.body).toEqual({ consumer_id: CONSUMER, business_id: BIZ, channel: 'notice_link' });

  await page.getByTestId('care-consent-code').click();
  await page.getByTestId('btn-send-otp').click();
  await page.getByTestId('otp').fill('654321');
  await page.getByTestId('btn-confirm-otp').click();
  await expect(page.getByTestId('kd2-body-input')).toBeVisible();
});

test('KD2: com a flag desligada, o detalhe não chama nada das anotações', async ({ page }) => {
  const of = await mockApi(page, { consent: 'granted', flag: false });
  await openDetail(page);
  await expect(page.getByTestId('kd2-body-input')).toHaveCount(0);
  expect(of('GET /v1/tenant/care/consent-requests')).toHaveLength(0);
});

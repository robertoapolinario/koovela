import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import * as ImagePicker from 'expo-image-picker';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@koovela/platform-flags/react', () => ({ ...jest.requireActual<object>('@koovela/platform-flags/react'), useFlag: (key: string) => key === 'engagement.care_notes' }));

// K02 pelo atendimento (spec 020 US1 a US3; Figma 212:1191, 212:1245 e 212:1331).
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, PRO, CONSUMER, APPT, NOTE, REQ, PHOTO, ALERT] = [11, 21, 55, 91, 92, 77, 93, 94].map(id) as [string, string, string, string, string, string, string, string];

function mockApi(initialConsent: 'granted' | null) {
  const calls: { key: string; body: unknown }[] = [];
  let consent: string | null = initialConsent;
  let alerts: unknown[] = [{ alert_id: ALERT, body: 'Alergia a amônia', created_at: '2026-10-14T12:00:00.000Z' }];
  const reply = (key: string, body: Record<string, unknown>): [number, unknown] => {
    switch (key) {
      case 'GET /v1/pro/agenda':
        return [200, { professional_id: PRO, synced_at: '2026-12-28T12:00:00.000Z', items: [{ appointment_id: APPT, business_id: BIZ, state: 'EM_ATENDIMENTO', service_name: 'Corte', start_at: '2026-12-28T12:00:00.000Z', end_at: '2026-12-28T12:40:00.000Z', consumer_id: CONSUMER, consumer_display_name: 'Ana' }] }];
      case 'GET /v1/tenant/care/consent-requests':
        return [200, { business_id: BIZ, consumer_id: CONSUMER, state: consent, notes_enabled: true, has_document: true, text_version: '1' }];
      case 'POST /v1/tenant/care/consent-requests':
        return [202, { request_id: REQ, state: 'requested', channel: body.channel, phone_masked: '+55 11 9****-4321' }];
      case `POST /v1/tenant/care/consent-requests/${REQ}/otp`:
        consent = 'granted';
        return [200, { state: 'granted' }];
      case `GET /v1/tenant/consumers/${CONSUMER}/care-alerts`:
        return [200, { has_active_alert: alerts.length > 0, items: alerts }];
      case `DELETE /v1/tenant/care-alerts/${ALERT}`:
        alerts = [];
        return [200, { alert_id: ALERT, state: 'deactivated' }];
      case `POST /v1/tenant/consumers/${CONSUMER}/care-alerts`:
        return [201, { alert_id: ALERT, body: body.body }];
      case `POST /v1/tenant/appointments/${APPT}/care-note-photos`:
        return [201, { photo_id: PHOTO, content_type: 'image/jpeg' }];
      case `POST /v1/tenant/appointments/${APPT}/care-notes`:
        return [201, { note_id: NOTE, appointment_id: APPT, state: 'saved', body: body.body, version_count: 1, photos: [{ photo_id: PHOTO, position: 1, content_type: 'image/jpeg' }], addenda: [] }];
      default:
        return [200, { items: [] }];
    }
  };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ key, body });
    const [status, data] = reply(key, body);
    return { status, headers: new Headers({ 'content-type': 'application/json' }), json: async () => data } as unknown as Response;
  }) as unknown as typeof fetch;
  return (key: string) => calls.filter((c) => c.key === key);
}

const press = (testID: string) =>
  act(async () => {
    await fireEvent.press(screen.getByTestId(testID));
  });

async function openAttendance() {
  await renderRouter('app', { initialUrl: '/agenda' });
  await screen.findByTestId('k01-item');
  await press('k01-item');
  await screen.findByTestId('k02-care-note');
}

it('K02: vê e desativa o alerta, anota com foto e cria alerta a partir do atendimento', async () => {
  const of = mockApi('granted');
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({
    canceled: false,
    assets: [
      { uri: 'file:///a.jpg', base64: 'QUJD', mimeType: 'image/jpeg', width: 1, height: 1 },
      { uri: 'file:///b.jpg', base64: 'A'.repeat(7 * 1024 * 1024), mimeType: 'image/jpeg', width: 1, height: 1 },
    ],
  });
  await openAttendance();
  expect(await screen.findByTestId('care-alert-text')).toHaveTextContent('Alergia a amônia');
  await press('care-alert-deactivate');
  await waitFor(() => expect(screen.queryByTestId('care-alert-banner')).toBeNull());

  await press('k02-care-note');
  await screen.findByTestId('k02-body-input');
  await press('k02-photo-add');
  expect(await screen.findByTestId('k02-photo-count')).toHaveTextContent('1 de 5 fotos');
  expect(screen.getByTestId('k02-error')).toHaveTextContent('Cada foto pode ter até 5 MB, em JPG, PNG ou WebP.');
  await act(async () => {
    fireEvent.changeText(screen.getByTestId('k02-body-input'), 'Tom 7.1');
    fireEvent(screen.getByTestId('k02-alert-toggle'), 'valueChange', true);
  });
  await act(async () => {
    fireEvent.changeText(await screen.findByTestId('k02-alert-input'), 'Couro sensível');
  });
  await press('k02-save-btn');
  expect(await screen.findByTestId('k02-notice')).toHaveTextContent('Anotação salva.');
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-note-photos`)).toEqual([expect.objectContaining({ body: { content_base64: 'QUJD', content_type: 'image/jpeg' } })]);
  expect(of(`POST /v1/tenant/appointments/${APPT}/care-notes`)[0]?.body).toEqual({ body: 'Tom 7.1', photo_upload_ids: [PHOTO] });
  expect(of(`POST /v1/tenant/consumers/${CONSUMER}/care-alerts`)[0]?.body).toEqual({ body: 'Couro sensível', business_id: BIZ });
});

it('K02 sem permissão: envia o pedido ao celular e, com o código, libera a anotação', async () => {
  const of = mockApi(null);
  await openAttendance();
  await press('k02-care-note');
  expect(await screen.findByText('Ana ainda não permitiu anotações')).toBeTruthy();
  expect(screen.queryByTestId('k02-body-input')).toBeNull();
  await press('k02-consent-send');
  expect(await screen.findByTestId('k02-consent-sent')).toHaveTextContent('Pedido enviado. Ana responde no próprio celular.');
  expect(of('POST /v1/tenant/care/consent-requests')[0]?.body).toEqual({ consumer_id: CONSUMER, business_id: BIZ, channel: 'notice_link' });

  await press('k02-consent-code');
  await act(async () => {
    fireEvent.changeText(await screen.findByTestId('k02-consent-otp'), '654321');
  });
  await press('k02-consent-confirm');
  expect(await screen.findByTestId('k02-body-input')).toBeTruthy();
});

import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

// Leitura das anotações pelo consumidor no app (spec 020 US4; Figma C03 209:2338 e C33 209:2421).
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
let mockCareOn = true;
jest.mock('@koovela/platform-flags/react', () => ({ ...jest.requireActual<object>('@koovela/platform-flags/react'), useFlag: (key: string) => mockCareOn && key === 'engagement.care_notes' }));

const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, PRO, APPT, OTHER] = [11, 21, 91, 92].map(id) as [string, string, string, string];
const note = (appointment_id: string, body: string) => ({
  note_id: appointment_id, appointment_id, author_name: 'Júlia Ramos', body, saved_at: '2026-11-27T14:42:00.000Z', photos: [],
  addenda: [{ addendum_id: id(95), author_name: 'Júlia Ramos', body: 'Usada máscara.', created_at: '2026-11-29T14:00:00.000Z' }],
});

function api() {
  const reads: string[] = [];
  const reply = (url: URL): unknown => {
    switch (url.pathname) {
      case `/v1/consumer/appointments/${APPT}`:
        return { appointment_id: APPT, business_id: BIZ, state: 'CONCLUIDO', business: { name: 'Studio Bela', slug: 'studio-bela' }, branch: { name: 'Pinheiros', address_full: null }, service_name: 'Corte + Escova', professional: { professional_id: PRO, display_name: 'Júlia Ramos' }, start_at: '2026-11-27T13:00:00.000Z', end_at: '2026-11-27T14:30:00.000Z', timezone: 'America/Sao_Paulo', allowed_actions: [] };
      case '/v1/consumer/care-notes':
        reads.push(url.search);
        return { items: [note(APPT, 'Cabelo sensibilizado nas pontas.'), note(OTHER, 'Outro atendimento.')] };
      case '/v1/consumer/care-consents':
        return { items: [{ business_id: BIZ, business_name: 'Studio Bela', state: 'granted', text_version: '1', requires_reconsent: false, granted_at: '2026-12-01T11:00:00.000Z' }] };
      default:
        return { items: [], flags: {} };
    }
  };
  global.fetch = jest.fn(async (url: string) => {
    const data = reply(new URL(String(url)));
    return { status: 200, ok: true, headers: new Headers({ 'content-type': 'application/json' }), json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
  }) as unknown as typeof fetch;
  return reads;
}
const open = (initialUrl: string) =>
  act(async () => {
    renderRouter('./app', { initialUrl });
  });

beforeEach(() => {
  mockCareOn = true;
});

it('C03: o atendimento concluído mostra só a anotação dele, com autor, data e adendo', async () => {
  const reads = api();
  await open(`/appointments/${APPT}`);
  expect(await screen.findAllByTestId('c03-note-card')).toHaveLength(1);
  expect(screen.getByText('Cabelo sensibilizado nas pontas.')).toBeTruthy();
  expect(screen.getByText(/^Júlia Ramos · 27\/11\/2026/)).toBeTruthy();
  expect(screen.getByText('Adendo de 29/11/2026 · Júlia Ramos')).toBeTruthy();
  expect(reads).toEqual([`?business_id=${BIZ}`]);
});

it('C33: "Ver anotações" abre as do negócio', async () => {
  const reads = api();
  await open('/perfil/anotacoes');
  await act(async () => {
    fireEvent.press(await screen.findByTestId(`notes-${BIZ}`));
  });
  expect(await screen.findAllByTestId('c03-note-card')).toHaveLength(2);
  expect(reads).toEqual([`?business_id=${BIZ}`]);
});

it('com a função desligada, nada é lido', async () => {
  mockCareOn = false;
  const reads = api();
  await open(`/appointments/${APPT}`);
  await screen.findByTestId('screen-C12');
  expect(reads).toHaveLength(0);
});

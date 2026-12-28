import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

// Histórico de anotações do cliente (spec 020 US2; Figma 212:1191 e 212:1395).
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('@koovela/platform-flags/react', () => ({ ...jest.requireActual<object>('@koovela/platform-flags/react'), useFlag: (key: string) => key === 'engagement.care_notes' }));

const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [BIZ, PRO, CONSUMER, APPT, OLD, OTHER, SERVICE] = [11, 21, 55, 91, 71, 72, 81].map(id) as [string, string, string, string, string, string, string];
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const note = (appointment_id: string, days: number, over: object) => ({
  note_id: appointment_id, appointment_id, item_id: SERVICE, author_professional_id: PRO, state: 'closed', body: `Anotação de ${days} dias`, version_count: 1, saved_at: daysAgo(days).toISOString(), editable_until: daysAgo(days - 1).toISOString(), photos: [], addenda: [], ...over,
});

function api() {
  const reply = (path: string): unknown => {
    switch (path) {
      case '/v1/pro/agenda':
        return { professional_id: PRO, synced_at: new Date().toISOString(), items: [{ appointment_id: APPT, business_id: BIZ, state: 'EM_ATENDIMENTO', service_name: 'Corte', start_at: new Date().toISOString(), end_at: new Date().toISOString(), consumer_id: CONSUMER, consumer_display_name: 'Ana' }] };
      case `/v1/tenant/consumers/${CONSUMER}/care-alerts`:
        return { has_active_alert: true, items: [{ alert_id: id(94), body: 'Alergia a amônia', author_name: 'Bia Lopes', created_at: '2026-10-14T12:00:00.000Z' }] };
      case `/v1/tenant/consumers/${CONSUMER}/care-notes`:
        return { items: [note(APPT, 0, { state: 'saved', is_author: true }), note(OLD, 40, { is_author: true }), note(OTHER, 120, { is_author: false, author_name: 'Bia Lopes' })] };
      case '/v1/tenant/catalog/services':
        return { items: [{ service_id: SERVICE, name: 'Coloração raiz' }], next_cursor: null };
      default:
        return { items: [] };
    }
  };
  global.fetch = jest.fn(async (url: string) => ({ status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => reply(new URL(String(url)).pathname) }) as unknown as Response) as unknown as typeof fetch;
}
const press = (testID: string) =>
  act(async () => {
    await fireEvent.press(screen.getByTestId(testID));
  });
const day = (n: number) => daysAgo(n).toLocaleDateString('pt-BR');

it('K02: do atendimento ao histórico, com autor, filtro por data, edição e adendo', async () => {
  api();
  await renderRouter('app', { initialUrl: '/agenda' });
  await screen.findByTestId('k01-item');
  await press('k01-item');
  expect(await screen.findByText('Alerta de Bia Lopes em 14/10/2026')).toBeTruthy();
  expect(await screen.findByText(`Sua última anotação · ${day(0)}`)).toBeTruthy();
  await press('k02-last-note');

  expect(await screen.findByText('Anotações de Ana')).toBeTruthy();
  expect(await screen.findAllByTestId('k02-history-note')).toHaveLength(3);
  expect(screen.getByText('Hoje · sua anotação')).toBeTruthy();
  expect(screen.getByText(`${day(120)} · Bia Lopes`)).toBeTruthy();
  expect((await screen.findAllByText('Coloração raiz')).length).toBe(3);
  expect(screen.getByTestId(`k02-open-${APPT}`)).toHaveTextContent('Editar');
  expect(screen.getByTestId(`k02-open-${OLD}`)).toHaveTextContent('Escrever adendo');
  expect(screen.queryByTestId(`k02-open-${OTHER}`)).toBeNull();

  await press('k02-filter-90');
  expect(screen.getAllByTestId('k02-history-note')).toHaveLength(2);
  await press('k02-filter-pick');
  await press(`k02-day-${day(120)}`);
  expect(screen.getAllByTestId('k02-history-note')).toHaveLength(1);

  await press('k02-filter-all');
  await press(`k02-open-${OLD}`);
  expect(await screen.findByTestId('k02-addendum-section')).toBeTruthy();
});

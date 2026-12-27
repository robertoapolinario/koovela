import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const BIZ = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV = '01950000-0000-7000-8000-000000000011';
const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';
const PV = '01950000-0000-7000-8000-0000000000aa';
const POLICY_TEXT = 'Cancelamento gratuito até 24 horas antes. Após esse prazo, multa de 50%.';

it('C08 exibe o texto da política e envia policy_version_ack na confirmação', async () => {
  let confirmBody: Record<string, unknown> | undefined;
  let state = 'RASCUNHO';
  const makeAppt = () => ({
    appointment_id: APPT,
    business_id: BIZ,
    branch_id: BR,
    item_kind: 'service',
    item_id: SV,
    state,
    business: { name: 'Salão Ágata', slug: 'salao-agata' },
    branch: { name: 'Centro', address_full: 'Rua Augusta, 500', neighborhood: 'Centro' },
    service_name: 'Corte',
    professional: { professional_id: PRO, display_name: 'Camila' },
    start_at: '2026-08-10T14:00:00.000Z',
    end_at: '2026-08-10T14:30:00.000Z',
    timezone: 'America/Sao_Paulo',
    frozen: { policy_version_id: PV },
    policy_consequences: { can_reschedule: true, can_cancel: true, text: POLICY_TEXT },
    allowed_actions: state === 'CONFIRMADO' ? ['reschedule', 'cancel'] : [],
  });

  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === '/v1/public/salao-agata/availability') {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          professionals: [{ professional_id: PRO, display_name: 'Camila' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        }),
      } as unknown as Response;
    }
    if (u.pathname === '/v1/consumer/businesses/salao-agata/appointments' || u.pathname === '/v1/public/salao-agata/appointments') {
      state = 'RASCUNHO';
      return { status: 201, headers: new Headers({ 'content-type': 'application/json' }), json: async () => makeAppt() } as unknown as Response;
    }
    if (u.pathname === `/v1/consumer/appointments/${APPT}/confirm`) {
      confirmBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      state = 'CONFIRMADO';
      return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => makeAppt() } as unknown as Response;
    }
    if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
      return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => makeAppt() } as unknown as Response;
    }
    return {
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ status: 'ok', version: 't', checked_at: '', checks: [], version_flags: 'v', flags: {} }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  await renderRouter('app', {
    initialUrl: `/salao-agata/book?branch_id=${BR}&item_kind=service&item_id=${SV}`,
  });

  const slot = await screen.findByTestId('c07-slot');
  await act(async () => {
    await fireEvent.press(slot);
  });

  expect(await screen.findByTestId('c08-policy-text')).toHaveTextContent(POLICY_TEXT);

  await act(async () => {
    await fireEvent.press(screen.getByTestId('c08-confirm-btn'));
  });

  expect(await screen.findByTestId('screen-C12')).toBeTruthy();
  expect(confirmBody?.policy_version_ack).toBe(PV);
});

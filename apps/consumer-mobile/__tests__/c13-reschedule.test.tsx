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
const APPT_NEW = '01950000-0000-7000-8000-000000000092';
const SLOT_NEW = '2026-08-12T16:00:00.000Z';
const POLICY_TEXT = 'Remarcação e cancelamento gratuitos até 24 horas antes.';

function makeAppt(overrides: Record<string, unknown> = {}) {
  return {
    appointment_id: APPT,
    business_id: BIZ,
    branch_id: BR,
    item_kind: 'service',
    item_id: SV,
    state: 'CONFIRMADO',
    business: { name: 'Salão Ágata', slug: 'salao-agata' },
    branch: { name: 'Centro', address_full: 'Rua Augusta, 500', neighborhood: 'Centro' },
    service_name: 'Corte',
    professional: { professional_id: PRO, display_name: 'Camila' },
    start_at: '2026-08-10T14:00:00.000Z',
    end_at: '2026-08-10T14:30:00.000Z',
    timezone: 'America/Sao_Paulo',
    policy_consequences: { can_reschedule: true, can_cancel: true, text: POLICY_TEXT },
    allowed_actions: ['reschedule', 'cancel'],
    ...overrides,
  };
}

describe('C13 · Remarcar no app do consumidor', () => {
  it('exibe a consequência da política, carrega horários e envia a remarcação', async () => {
    let rescheduleBody: Record<string, unknown> | undefined;
    let availabilityCalled = false;
    let current = makeAppt();

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => current } as unknown as Response;
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT_NEW}`) {
        return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => current } as unknown as Response;
      }
      if (u.pathname === '/v1/public/salao-agata/availability') {
        availabilityCalled = true;
        return {
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            professionals: [{ professional_id: PRO, display_name: 'Camila' }],
            days: [{ date: '2026-08-12', starts: [{ start: SLOT_NEW, professional_ids: [PRO] }] }],
          }),
        } as unknown as Response;
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}/reschedule`) {
        rescheduleBody = init?.body ? JSON.parse(String(init.body)) : undefined;
        current = makeAppt({ appointment_id: APPT_NEW, start_at: SLOT_NEW, end_at: '2026-08-12T16:30:00.000Z' });
        return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => current } as unknown as Response;
      }
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ items: [] }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await renderRouter('app', { initialUrl: `/appointments/${APPT}` });

    expect(await screen.findByTestId('c13-policy-text')).toHaveTextContent(POLICY_TEXT);

    await act(async () => {
      await fireEvent.press(screen.getByTestId('c13-reschedule-open'));
    });

    const slot = await screen.findByTestId('c13-reschedule-slot');
    expect(availabilityCalled).toBe(true);

    await act(async () => {
      await fireEvent.press(slot);
    });
    await act(async () => {
      await fireEvent.press(screen.getByTestId('c13-reschedule-confirm'));
    });

    expect(rescheduleBody?.start).toBe(SLOT_NEW);
  });

  it('mostra erro claro e recarrega horários quando há conflito 409', async () => {
    let availabilityCalls = 0;

    global.fetch = jest.fn(async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return { status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => makeAppt() } as unknown as Response;
      }
      if (u.pathname === '/v1/public/salao-agata/availability') {
        availabilityCalls += 1;
        return {
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            professionals: [{ professional_id: PRO, display_name: 'Camila' }],
            days: [{ date: '2026-08-12', starts: [{ start: SLOT_NEW, professional_ids: [PRO] }] }],
          }),
        } as unknown as Response;
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}/reschedule`) {
        return {
          status: 409,
          headers: new Headers({ 'content-type': 'application/problem+json' }),
          json: async () => ({
            code: 'scheduling.slot_unavailable',
            title: 'Horário indisponível',
            detail: 'Este horário acabou de ser reservado por outra pessoa.',
          }),
        } as unknown as Response;
      }
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ items: [] }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await renderRouter('app', { initialUrl: `/appointments/${APPT}` });

    await act(async () => {
      await fireEvent.press(await screen.findByTestId('c13-reschedule-open'));
    });

    const slot = await screen.findByTestId('c13-reschedule-slot');
    await act(async () => {
      await fireEvent.press(slot);
    });
    await act(async () => {
      await fireEvent.press(screen.getByTestId('c13-reschedule-confirm'));
    });

    expect(await screen.findByTestId('c13-reschedule-error')).toHaveTextContent('Este horário acabou de ser reservado por outra pessoa.');
    expect(availabilityCalls).toBe(2);
  });
});

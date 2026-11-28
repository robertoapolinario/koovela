import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import * as SecureStore from 'expo-secure-store';

/** T082 — C18: excluir a conta em até 3 toques (SC-008) e aparelhos conectados com encerramento. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const C = '0190f0a1-0000-7000-8000-0000000000c9';
const S1 = '0190f0a1-0000-7000-8000-0000000000d1';
const S2 = '0190f0a1-0000-7000-8000-0000000000d2';
let calls: { path: string; method: string; body?: unknown }[] = [];
let future = false;
const json = (status: number, body: unknown) => ({ status, headers: new Headers(), json: async () => body }) as unknown as Response;

beforeEach(() => {
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, method, body });
    if (path === '/v1/consumer/me') return json(200, { consumer_id: C, name: 'Ana Souza', phone_masked: '+55 11 9****-4321', email: null, email_verified: false, cpf_masked: null, birth_date: null, profile_stage: 1 });
    if (path === '/v1/consumer/me/deletion/otp') return json(202, { challenge_id: C, resend_after_seconds: 60 });
    if (path === '/v1/consumer/me/deletion') return future && !body.acknowledge_future_appointments ? json(409, { code: 'identity.future_appointments', detail: 'Você tem 1 agendamento(s) futuro(s).' }) : json(202, null);
    if (path === '/v1/me/sessions') return json(200, { items: [{ session_id: S1, surface: 'consumer_app', device_name: 'iPhone', country: 'BR', last_used_at: '2026-11-28T12:00:00Z', current: true }, { session_id: S2, surface: 'consumer_web', device_name: 'Chrome', country: 'BR', last_used_at: '2026-11-20T12:00:00Z', current: false }] });
    if (path.startsWith('/v1/me/sessions/')) return json(204, null);
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [] });
  }) as unknown as typeof fetch;
});

describe('C18 · perfil', () => {
  it('excluir a conta: perfil → excluir → código → excluir (3 toques)', async () => {
    future = false;
    await renderRouter('app', { initialUrl: '/profile' });
    expect(await screen.findByText('Ana Souza')).toBeTruthy();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('row-delete'));
    });
    expect(await screen.findByTestId('screen-C18-delete')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('otp'), '123456');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('delete-confirm'));
    });
    expect(calls.find((c) => c.path === '/v1/consumer/me/deletion')?.body).toEqual({ challenge_id: C, code: '123456' });
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith('koovela.refresh');
  });

  it('com agendamentos futuros pede a confirmação explícita', async () => {
    future = true;
    await renderRouter('app', { initialUrl: '/perfil/excluir' });
    expect(await screen.findByTestId('screen-C18-delete')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('otp'), '123456');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('delete-confirm'));
    });
    expect(await screen.findByText('Excluir mesmo assim')).toBeTruthy();
    await act(async () => {
      await fireEvent.press(screen.getByTestId('delete-confirm'));
    });
    expect(calls.filter((c) => c.path === '/v1/consumer/me/deletion').at(-1)?.body).toEqual({ challenge_id: C, code: '123456', acknowledge_future_appointments: true });
  });

  it('aparelhos conectados: este aparelho e encerrar outro', async () => {
    await renderRouter('app', { initialUrl: '/perfil/aparelhos' });
    expect(await screen.findAllByTestId('device')).toHaveLength(2);
    expect(screen.getByText('Este aparelho')).toBeTruthy();
    await act(async () => {
      await fireEvent.press(screen.getByTestId(`end-${S2}`));
    });
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe(`/v1/me/sessions/${S2}`);
  });
});

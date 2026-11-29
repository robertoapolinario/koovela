import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import * as SecureStore from 'expo-secure-store';

/**
 * T025 — etapa 1 no app (C02): pedir código, confirmar e voltar à ação de origem; "reenviar" só após
 * 60 s; contato do suporte depois de 3 falhas de entrega; refresh guardado no secure-store.
 */
jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
    setItemAsync: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    getItemAsync: jest.fn(async (k: string) => store.get(k) ?? null),
    deleteItemAsync: jest.fn(async (k: string) => void store.delete(k)),
  };
});
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const CHALLENGE = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eaa';
type Call = { url: string; body?: unknown };
let calls: Call[] = [];
let failures = 0;

const json = (status: number, body: unknown) => ({ status, headers: new Headers(), json: async () => body }) as unknown as Response;
beforeEach(() => {
  calls = [];
  failures = 0;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname; // a base vem do SdkProvider do app
    calls.push({ url: path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/v1/auth/otp/request') return json(202, { challenge_id: CHALLENGE, resend_after_seconds: 60 });
    if (path === `/v1/auth/otp/${CHALLENGE}/delivery`) return json(200, { delivery_failures: failures, show_support_contact: failures >= 3 });
    if (path === '/v1/auth/otp/verify') return json(200, { session_id: 's', kind: 'consumer', access_token: 'AT', refresh_token: 'RT', expires_in: 900, access_expires_at: '2026-11-28T12:15:00Z' });
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [] });
  }) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

/** `fakeTimers`: o relógio falso começa depois da primeira renderização (a navegação usa timers reais). */
async function pedirCodigo(fakeTimers = false) {
  await renderRouter('app', { initialUrl: '/entrar?mode=signup&returnTo=/loyalty' });
  expect(await screen.findByTestId('screen-C02')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('name'), 'Ana Souza');
  await fireEvent.changeText(screen.getByTestId('phone'), '11987654321');
  expect(screen.getByTestId('phone').props.value).toBe('(11) 98765-4321');
  if (fakeTimers) jest.useFakeTimers();
  await act(async () => {
    await fireEvent.press(screen.getByTestId('send'));
  });
}

describe('C02 · entrada por OTP', () => {
  it('pede o código com nome e E.164, confirma, guarda o refresh e volta à origem', async () => {
    await pedirCodigo();
    expect(calls.find((c) => c.url === '/v1/auth/otp/request')?.body).toEqual({ phone: '+5511987654321', name: 'Ana Souza' });
    expect(screen.getByText('Enviamos um código por SMS para (11) 9••••-4321')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('otp'), '482913');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('verify'));
    });
    expect(calls.find((c) => c.url === '/v1/auth/otp/verify')?.body).toEqual({ challenge_id: CHALLENGE, code: '482913', surface: 'consumer_app' });
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('koovela.refresh', 'RT', expect.anything());
    expect(await screen.findByTestId('screen-C15')).toBeTruthy();
  });

  it('"reenviar" só aparece depois de 60 s', async () => {
    await pedirCodigo(true);
    expect(screen.getByTestId('resend-countdown').props.children).toBe('Reenviar código em 1:00');
    expect(screen.queryByTestId('resend')).toBeNull();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(59_000);
    });
    expect(screen.getByTestId('resend-countdown').props.children).toBe('Reenviar código em 0:01');
    expect(screen.queryByTestId('resend')).toBeNull();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId('resend')).toBeTruthy();
  });

  it('depois de 3 falhas de entrega mostra o contato do suporte', async () => {
    await pedirCodigo(true);
    expect(screen.queryByTestId('support-contact')).toBeNull();
    failures = 3;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.getByTestId('support-contact')).toBeTruthy();
  });
});

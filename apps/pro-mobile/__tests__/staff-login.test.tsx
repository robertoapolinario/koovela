import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import * as SecureStore from 'expo-secure-store';

/**
 * T057 — entrada no app do colaborador: e-mail e senha, segundo fator, refresh no secure-store;
 * primeira vez: cadastro do TOTP e códigos de recuperação.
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
jest.mock('react-native-passkey', () => ({ Passkey: { get: jest.fn(), create: jest.fn() } }));

const C = '0190f0a1-0000-7000-8000-0000000000c9';
const T = '0190f0a1-0000-7000-8000-00000000000a';
let enrolled = true;
let calls: { path: string; body?: unknown }[] = [];
const json = (status: number, body: unknown) => ({ status, headers: new Headers(), json: async () => body }) as unknown as Response;
const session = { session_id: C, kind: 'staff', access_token: 'AT', refresh_token: 'RT', expires_in: 900, access_expires_at: '2026-11-28T12:15:00Z', active_tenant_id: T, tenants: [{ tenant_id: T, roles: ['professional'] }] };

beforeEach(() => {
  calls = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body });
    if (path === '/v1/auth/staff/login') return json(200, { mfa_challenge_id: C, methods: enrolled ? ['totp', 'recovery_code'] : [], enrollment_required: !enrolled });
    if (path === '/v1/auth/staff/mfa') return body.code === '123456' ? json(200, session) : json(400, { code: 'identity.mfa_invalid', detail: 'Código inválido.' });
    if (path === '/v1/auth/staff/mfa/totp/enroll') return json(200, { secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Koovela:x?secret=JBSWY3DPEHPK3PXP' });
    if (path === '/v1/auth/staff/mfa/totp/confirm') return json(200, { ...session, recovery_codes: Array.from({ length: 10 }, (_, i) => `abcdefgh2${i}`) });
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [] });
  }) as unknown as typeof fetch;
});

async function loginAs() {
  await renderRouter('app', { initialUrl: '/entrar' });
  expect(await screen.findByTestId('screen-staff-login')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('email'), 'julia@sintetico.test');
  await fireEvent.changeText(screen.getByTestId('password'), 'senha certa e longa');
  await act(async () => {
    await fireEvent.press(screen.getByTestId('login'));
  });
}

describe('entrada no app do colaborador', () => {
  it('senha e TOTP; guarda o refresh e abre a agenda', async () => {
    enrolled = true;
    await loginAs();
    expect(calls.find((c) => c.path === '/v1/auth/staff/login')?.body).toEqual({ email: 'julia@sintetico.test', password: 'senha certa e longa', surface: 'pro_app' });
    expect(await screen.findByTestId('screen-staff-mfa')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('otp'), '000000');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('verify'));
    });
    expect((await screen.findByTestId('form-error')).props.children).toBe('Código inválido.');
    await fireEvent.changeText(screen.getByTestId('otp'), '123456');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('verify'));
    });
    expect(SecureStore.setItemAsync).toHaveBeenCalledWith('koovela.pro.refresh', 'RT', expect.anything());
    expect(await screen.findByTestId('screen-K01')).toBeTruthy();
  });

  it('primeira vez: cadastra o TOTP e mostra os 10 códigos de recuperação', async () => {
    enrolled = false;
    await loginAs();
    expect(await screen.findByTestId('screen-staff-enroll')).toBeTruthy();
    expect((await screen.findByTestId('totp-secret')).props.children).toBe('JBSWY3DPEHPK3PXP');
    await fireEvent.changeText(screen.getByTestId('otp'), '123456');
    await act(async () => {
      await fireEvent.press(screen.getByTestId('confirm'));
    });
    expect(await screen.findByTestId('screen-staff-recovery')).toBeTruthy();
    expect(screen.getByTestId('recovery-codes').props.children).toHaveLength(10);
    await act(async () => {
      await fireEvent.press(screen.getByTestId('recovery-done'));
    });
    expect(await screen.findByTestId('screen-K01')).toBeTruthy();
  });
});

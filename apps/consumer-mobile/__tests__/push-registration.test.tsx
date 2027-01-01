/** Registro do aparelho para push pela entrada real: o layout raiz e o fim do login (spec 011, T023). */
import { act, render, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import RootLayout from '../app/_layout';
import { clearSession, saveSession } from '../app/session';

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { HIGH: 4 },
  getPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'ExponentPushToken[aparelho-1]' })),
  unregisterForNotificationsAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: { eas: { projectId: 'projeto-de-teste' } } } } }));
jest.mock('expo-router', () => ({ Stack: () => null }));
jest.mock('@koovela/ui-native/load-fonts', () => ({ useKoovelaFonts: () => true }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined), deleteItemAsync: jest.fn(async () => undefined), AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1 }));

const calls = () => (globalThis.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/v1/consumer/devices'));
const login = (n: number) => act(async () => saveSession({ access_token: `acesso-${n}`, refresh_token: `renova-${n}`, expires_in: 900 }));

beforeEach(() => {
  jest.clearAllMocks();
  globalThis.fetch = jest.fn(async () => new Response(JSON.stringify({ registered: true }), { status: 201, headers: { 'content-type': 'application/json' } })) as never;
});
afterEach(async () => act(async () => clearSession()));

it('depois do login, pede a permissão e registra o aparelho uma vez, com a sessão da pessoa', async () => {
  await render(<RootLayout />);
  expect(calls()).toHaveLength(0);
  await login(1);
  await waitFor(() => expect(calls()).toHaveLength(1));
  const [, init] = calls()[0] as [string, RequestInit];
  expect(init.method).toBe('POST');
  expect(JSON.parse(String(init.body))).toEqual({ channel: 'push', token: 'ExponentPushToken[aparelho-1]' });
  expect(new Headers(init.headers).get('authorization')).toBe('Bearer acesso-1');
  expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'projeto-de-teste' });

  // A renovação da sessão não registra de novo.
  await login(2);
  expect(calls()).toHaveLength(1);
});

it('quem recusou a permissão não é registrado nem perguntado de novo', async () => {
  (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValueOnce({ granted: false, canAskAgain: false });
  await render(<RootLayout />);
  await login(1);
  await waitFor(() => expect(Notifications.getPermissionsAsync).toHaveBeenCalled());
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(calls()).toHaveLength(0);
});

it('no fim da sessão, o aparelho deixa de receber os avisos da pessoa', async () => {
  await render(<RootLayout />);
  await login(1);
  await waitFor(() => expect(calls()).toHaveLength(1));
  await act(async () => clearSession());
  await waitFor(() => expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1));
});

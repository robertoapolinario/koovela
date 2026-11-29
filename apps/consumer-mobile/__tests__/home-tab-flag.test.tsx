import { act, renderRouter, screen } from 'expo-router/testing-library';
import { withFlag } from '@koovela/testing/with-flag';

/** Aba Início (C00) atrás de `discovery.home_tab`, ligada e desligada (spec 004, REQ-FLG-013). */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

withFlag('discovery.home_tab', [true, false], (on, flags) => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url: string) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/flags') return { status: 200, headers: new Headers({ etag: '"h1"' }), json: async () => ({ version: 'v1', flags }) } as unknown as Response;
      return { status: 200, headers: new Headers(), json: async () => ({ status: 'ok', version: 't', checked_at: '', checks: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  it(on ? 'mostra a aba Início' : 'esconde a aba Início', async () => {
    await renderRouter('app', { initialUrl: '/' });
    expect(await screen.findByTestId('screen-C03')).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });
    if (on) expect(await screen.findByTestId('tab-C00')).toBeTruthy();
    else expect(screen.queryByTestId('tab-C00')).toBeNull();
  });
});

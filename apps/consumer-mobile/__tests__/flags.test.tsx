import { act, renderRouter, screen } from 'expo-router/testing-library';
import { withFlag } from '@koovela/testing/with-flag';

/** T039 — faixa de exemplo atrás de `platform.example_banner`, ligada e desligada (REQ-FLG-013). */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

withFlag('platform.example_banner', [true, false], (on, flags) => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url: string) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/flags') return { status: 200, headers: new Headers({ etag: '"e1"' }), json: async () => ({ version: 'v1', flags: { 'payments.checkout_kill': true, ...flags } }) } as unknown as Response;
      return { status: 200, headers: new Headers(), json: async () => ({ status: 'ok', version: 't', checked_at: '', checks: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;
  });

  it(on ? 'mostra a faixa' : 'não mostra a faixa', async () => {
    await renderRouter('app', { initialUrl: '/' });
    expect(await screen.findByTestId('screen-C03')).toBeTruthy();
    if (on) expect(await screen.findByTestId('example-banner')).toBeTruthy();
    else {
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.queryByTestId('example-banner')).toBeNull();
    }
  });
});

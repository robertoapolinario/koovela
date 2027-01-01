import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import * as flags from '@koovela/platform-flags/react';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const BIZ = '01950000-0000-7000-8000-000000000011';

function mockCareApi(state: 'requested' | 'granted' = 'requested') {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const res = (status: number, body: unknown) =>
    ({
      status,
      ok: status >= 200 && status < 300,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => body,
      text: async () => JSON.stringify(body ?? {}),
    }) as unknown as Response;

  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    const method = init?.method ?? 'GET';
    if (pathname === '/v1/consumer/care-consents' && method === 'GET') {
      return res(200, {
        items: [
          {
            business_id: BIZ,
            business_name: 'Studio Bela',
            person_type: 'individual',
            document_formatted: 'CPF ***.456.789-**',
            state,
            text_version: '1',
            consent_text: 'Quem pede. Studio Bela, CPF ***.456.789-**, pede sua permissão.',
            requires_reconsent: false,
            channel: 'app',
            requested_at: '2026-12-01T10:00:00.000Z',
            expires_at: '2026-12-08T10:00:00.000Z',
            granted_at: state === 'granted' ? '2026-12-01T11:00:00.000Z' : null,
            revoked_at: null,
          },
        ],
        current_text: { version: '1', title: 'Permissão', body: 'Texto', broadens_use: false },
      });
    }
    if (pathname === `/v1/consumer/care-consents/${BIZ}` && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { decision: string; text_version: string };
      sent.push({ url: pathname, method, body });
      return res(200, {
        consent_id: '01950000-0000-7000-8000-000000000022',
        business_id: BIZ,
        state: body.decision === 'grant' ? 'granted' : body.decision === 'revoke' ? 'revoked' : 'refused',
        text_version: body.text_version,
        channel: 'app',
        decided_at: '2026-12-01T12:00:00.000Z',
      });
    }
    return res(200, { items: [], flags: {} });
  }) as unknown as typeof fetch;

  return sent;
}

describe('C32 e C33 — consentimento de anotações no app do consumidor (spec 020 US1)', () => {
  it('C32 exibe texto com CPF mascarado e envia decisão ao tocar em Permito', async () => {
    jest.spyOn(flags, 'useFlag').mockImplementation((k) => k === 'engagement.care_notes');
    const sent = mockCareApi('requested');

    await act(async () => {
      renderRouter('./app', { initialUrl: `/care-consent/${BIZ}` });
    });

    expect(screen.getByText('Studio Bela pode anotar sobre seus atendimentos?')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('toggle-full-text'));
    });
    expect(screen.getByText(/CPF \*\*\*\.456\.789-\*\*/)).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('btn-grant'));
    });
    expect(sent).toEqual([{ url: `/v1/consumer/care-consents/${BIZ}`, method: 'PUT', body: { decision: 'grant', text_version: '1', channel: 'app' } }]);
    expect(screen.getByTestId('consent-outcome-granted')).toBeTruthy();
  });

  it('C33 lista permissões e revoga ao tocar em Deixar de permitir', async () => {
    jest.spyOn(flags, 'useFlag').mockImplementation((k) => k === 'engagement.care_notes');
    const sent = mockCareApi('granted');

    await act(async () => {
      renderRouter('./app', { initialUrl: '/perfil/anotacoes' });
    });

    expect(screen.getByText('Studio Bela')).toBeTruthy();
    expect(screen.getByText('Permitido')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId(`revoke-${BIZ}`));
    });
    expect(sent).toEqual([]);
    await act(async () => {
      fireEvent.press(screen.getByTestId(`revoke-confirm-${BIZ}`));
    });
    expect(sent).toEqual([{ url: `/v1/consumer/care-consents/${BIZ}`, method: 'PUT', body: { decision: 'revoke', text_version: '1', channel: 'app' } }]);
  });
});

import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

/** T037 — C09: envia e-mail, CPF e nascimento; aviso do link de confirmação; volta à ação ao completar. */
jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const ME = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
let patches: unknown[] = [];
let verified = false;
const json = (status: number, body: unknown) => ({ status, headers: new Headers(), json: async () => body }) as unknown as Response;
const profile = (extra: Record<string, unknown> = {}) => ({ consumer_id: ME, name: 'Ana', phone_masked: '+55 11 9****-4321', email: null, email_verified: false, cpf_masked: null, birth_date: null, profile_stage: 1, ...extra });

beforeEach(() => {
  patches = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/consumer/me' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      patches.push(body);
      if (body.cpf === '11111111111') return json(422, { code: 'identity.cpf_invalid', detail: 'Confira o CPF.' });
      return json(200, profile({ email: body.email, email_verified: verified, cpf_masked: '***.444.777-**', birth_date: body.birth_date, profile_stage: verified ? 2 : 1 }));
    }
    if (path === '/v1/consumer/me') return json(200, profile());
    return json(200, { status: 'ok', version: 't', checked_at: '', checks: [] });
  }) as unknown as typeof fetch;
});

async function fill(cpf = '11144477735') {
  await renderRouter('app', { initialUrl: '/perfil/etapa-2?returnTo=/loyalty' });
  expect(await screen.findByTestId('screen-C09')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('email'), 'ana@exemplo.com.br');
  await fireEvent.changeText(screen.getByTestId('cpf'), cpf);
  await fireEvent.changeText(screen.getByTestId('birth'), '14031992');
  expect(screen.getByTestId('birth').props.value).toBe('14/03/1992');
  await act(async () => {
    await fireEvent.press(screen.getByTestId('save'));
  });
}

describe('C09 · etapa 2', () => {
  it('envia os dados no formato da API e avisa do link de confirmação', async () => {
    verified = false;
    await fill();
    expect(patches[0]).toEqual({ email: 'ana@exemplo.com.br', cpf: '11144477735', birth_date: '1992-03-14' });
    expect(await screen.findByTestId('email-pending')).toBeTruthy();
    expect(screen.getByTestId('cpf').props.editable).toBe(false);
  });

  it('com o e-mail já confirmado, completa e volta à ação de origem', async () => {
    verified = true;
    await fill();
    expect(await screen.findByTestId('screen-C15')).toBeTruthy();
  });

  it('CPF recusado mostra a mensagem da API', async () => {
    verified = false;
    await fill('11111111111');
    expect((await screen.findByTestId('form-error')).props.children).toBe('Confira o CPF.');
  });
});

import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { withFlag } from '@koovela/testing/with-flag';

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
const APPT = '01950000-0000-7000-8000-000000000095';

function jsonRes(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json', ...extraHeaders }),
    json: async () => body,
  } as unknown as Response;
}

function makeAppt(state: string) {
  return {
    appointment_id: APPT,
    business_id: BIZ,
    branch_id: BR,
    item_kind: 'service',
    item_id: SV,
    state,
    business: { name: 'Salão Ágata', slug: 'salao-agata' },
    branch: {
      name: 'Centro',
      address_full: state === 'CONFIRMADO' ? 'Rua Augusta, 500' : null,
      neighborhood: 'Centro',
    },
    service_name: 'Corte',
    professional: { professional_id: PRO, display_name: 'Camila' },
    start_at: '2026-08-10T14:00:00.000Z',
    end_at: '2026-08-10T14:30:00.000Z',
    timezone: 'America/Sao_Paulo',
    price: { amount_cents: 8000, currency: 'BRL' },
    allowed_actions: state === 'CONFIRMADO' ? ['reschedule', 'cancel', 'add_to_calendar'] : [],
  };
}

describe('US2 Consumer Mobile — C08 -> C11 Checkout & C18 -> C10 Cartões Salvos', () => {
  it('C08 -> C11 Pix gera código copia-e-cola, contagem regressiva e confirma', async () => {
    let state = 'RASCUNHO';

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';

      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } }, 200, { etag: '"f1"' });
      }
      if (u.pathname === '/v1/public/salao-agata/availability') {
        return jsonRes({
          professionals: [{ professional_id: PRO, display_name: 'Camila' }],
          days: [{ date: '2026-08-10', starts: [{ start: '2026-08-10T14:00:00.000Z', professional_ids: [PRO] }] }],
        });
      }
      if (u.pathname === '/v1/consumer/businesses/salao-agata/appointments') {
        state = 'RASCUNHO';
        return jsonRes(makeAppt(state), 201);
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}/confirm`) {
        state = 'PENDENTE_PAGAMENTO';
        return jsonRes(makeAppt(state));
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return jsonRes(makeAppt(state));
      }
      if (u.pathname === '/v1/consumer/cards') {
        return jsonRes({ cards: [] });
      }
      if (method === 'POST' && u.pathname === `/v1/consumer/appointments/${APPT}/payments`) {
        return jsonRes(
          {
            payment_id: '01950000-0000-7000-8000-000000000511',
            state: 'pending',
            method: 'pix',
            amount: { amount_cents: 8000, currency: 'BRL' },
            pix: {
              qr_code_svg: '<svg/>',
              copy_paste: '00020126580014br.gov.bcb.pix-mobile-test',
              expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
            },
          },
          201,
        );
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;

    await renderRouter('app', {
      initialUrl: `/salao-agata/book?branch_id=${BR}&item_kind=service&item_id=${SV}`,
    });

    const slot = await screen.findByTestId('c07-slot');
    await act(async () => {
      await fireEvent.press(slot);
    });
    expect(await screen.findByTestId('screen-C08')).toBeTruthy();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('c08-confirm-btn'));
    });
    expect(await screen.findByTestId('screen-C11')).toBeTruthy();

    const genPix = await screen.findByTestId('c11-generate-pix-btn');
    await act(async () => {
      await fireEvent.press(genPix);
    });

    expect(await screen.findByTestId('c11-pix-copy-paste')).toHaveTextContent('00020126580014br.gov.bcb.pix-mobile-test');
    expect(screen.getByTestId('c11-pix-countdown')).toBeTruthy();
  });

  it('C11 Cartão envia apenas card_token (zero PAN/CVV) e exibe aviso de cartão vencido', async () => {
    let capturedBody = '';

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';

      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } }, 200, { etag: '"f2"' });
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return jsonRes(makeAppt('PENDENTE_PAGAMENTO'));
      }
      if (u.pathname === '/v1/consumer/cards') {
        return jsonRes({
          cards: [
            {
              card_id: '01950000-0000-7000-8000-000000000601',
              brand: 'Visa',
              last4: '1111',
              exp_month: 1,
              exp_year: 2022,
              is_expired: true,
              consent_purchase_at: '2025-01-01T00:00:00.000Z',
              consent_fee_at: null,
              consent_recurring_at: null,
            },
          ],
        });
      }
      if (method === 'POST' && u.pathname === `/v1/consumer/appointments/${APPT}/payments`) {
        capturedBody = String(init?.body ?? '');
        return jsonRes(
          {
            payment_id: '01950000-0000-7000-8000-000000000512',
            state: 'approved',
            method: 'card',
            amount: { amount_cents: 8000, currency: 'BRL' },
          },
          201,
        );
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;

    await renderRouter('app', {
      initialUrl: `/booking/payment?appointment_id=${APPT}&slug=salao-agata`,
    });

    const cardTab = await screen.findByTestId('c11-tab-card');
    await act(async () => {
      await fireEvent.press(cardTab);
    });

    expect(await screen.findByTestId('c11-card-expired-badge')).toBeTruthy();
    expect(screen.getByTestId('c11-card-expired-warning')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('c11-card-number'), '4111 1111 1111 4242');
    await fireEvent.changeText(screen.getByTestId('c11-card-holder'), 'Maria Silva');
    await fireEvent.changeText(screen.getByTestId('c11-card-expiry'), '12/30');
    await fireEvent.changeText(screen.getByTestId('c11-card-cvv'), '737');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('c11-pay-card-btn'));
    });

    const payload = JSON.parse(capturedBody) as Record<string, unknown>;
    expect(payload.method).toBe('card');
    expect(String(payload.card_token)).toMatch(/^tok_fake_visa_4242_/);
    expect(payload).not.toHaveProperty('card_number');
    expect(payload).not.toHaveProperty('pan');
    expect(payload).not.toHaveProperty('cvv');
    expect(capturedBody).not.toContain('4111111111114242');
    expect(capturedBody).not.toContain('737');
  });

  it('C11 exibe fallback presencial quando PSP retorna 503', async () => {
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';

      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } }, 200, { etag: '"f3"' });
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return jsonRes(makeAppt('PENDENTE_PAGAMENTO'));
      }
      if (u.pathname === '/v1/consumer/cards') {
        return jsonRes({ cards: [] });
      }
      if (method === 'POST' && u.pathname === `/v1/consumer/appointments/${APPT}/payments`) {
        return jsonRes({ code: 'payments.psp_unavailable' }, 503);
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;

    await renderRouter('app', {
      initialUrl: `/booking/payment?appointment_id=${APPT}&slug=salao-agata&payment_mode=online_and_on_site`,
    });

    const genPix = await screen.findByTestId('c11-generate-pix-btn');
    await act(async () => {
      await fireEvent.press(genPix);
    });

    expect(await screen.findByTestId('c11-psp-unavailable')).toBeTruthy();
    expect(screen.getByTestId('c11-on-site-fallback-btn')).toBeTruthy();
  });

  it('C18 -> C10 lista cartões salvos com aviso de vencido e remove cartão', async () => {
    let cards = [
      {
        card_id: '01950000-0000-7000-8000-000000000701',
        brand: 'Visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2030,
        is_expired: false,
        consent_purchase_at: '2026-01-01T00:00:00.000Z',
        consent_fee_at: null,
        consent_recurring_at: null,
      },
      {
        card_id: '01950000-0000-7000-8000-000000000702',
        brand: 'Mastercard',
        last4: '9999',
        exp_month: 1,
        exp_year: 2022,
        is_expired: true,
        consent_purchase_at: '2025-01-01T00:00:00.000Z',
        consent_fee_at: null,
        consent_recurring_at: null,
      },
    ];

    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';

      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.enabled': true, 'payments.checkout_kill': true } });
      }
      if (u.pathname === '/v1/consumer/me') {
        return jsonRes({
          consumer_id: '01950000-0000-7000-8000-000000000800',
          name: 'Maria Silva',
          phone_masked: '(11) 9****-0001',
          profile_stage: 2,
        });
      }
      if (method === 'GET' && u.pathname === '/v1/consumer/cards') {
        return jsonRes({ cards });
      }
      if (method === 'DELETE' && u.pathname.startsWith('/v1/consumer/cards/')) {
        const id = u.pathname.split('/').pop();
        cards = cards.filter((c) => c.card_id !== id);
        return { status: 204, headers: new Headers(), json: async () => undefined } as unknown as Response;
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;

    await renderRouter('app', { initialUrl: '/profile' });
    const row = await screen.findByTestId('row-payment-methods');
    await act(async () => {
      await fireEvent.press(row);
    });

    expect(await screen.findByTestId('screen-C10')).toBeTruthy();
    expect(await screen.findAllByTestId('c10-card-item')).toHaveLength(2);
    expect(screen.getByTestId('c10-card-expired-badge')).toBeTruthy();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('c10-remove-01950000-0000-7000-8000-000000000702'));
    });

    expect(await screen.findByTestId('c10-notice')).toBeTruthy();
    expect(screen.getAllByTestId('c10-card-item')).toHaveLength(1);
  });
});

withFlag('payments.checkout_kill', [true, false], (on, flags) => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.enabled': true, ...flags } }, 200, { etag: '"fk"' });
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return jsonRes(makeAppt('PENDENTE_PAGAMENTO'));
      }
      if (u.pathname === '/v1/consumer/cards') {
        return jsonRes({ cards: [] });
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;
  });

  it(on ? 'exibe checkout Pix/Cartão quando payments.checkout_kill está ligada' : 'exibe indisponibilidade quando payments.checkout_kill está desligada', async () => {
    await renderRouter('app', { initialUrl: `/booking/payment?appointment_id=${APPT}&slug=salao-agata` });
    expect(await screen.findByTestId('screen-C11')).toBeTruthy();
    if (on) {
      expect(await screen.findByTestId('c11-pix-panel')).toBeTruthy();
    } else {
      expect(await screen.findByTestId('c11-psp-unavailable')).toBeTruthy();
    }
  });
});

withFlag('payments.enabled', [true, false], (on, flags) => {
  beforeEach(() => {
    global.fetch = jest.fn(async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname === '/v1/flags') {
        return jsonRes({ version: 'v1', flags: { 'payments.checkout_kill': true, ...flags } }, 200, { etag: '"fe"' });
      }
      if (u.pathname === `/v1/consumer/appointments/${APPT}`) {
        return jsonRes(makeAppt('PENDENTE_PAGAMENTO'));
      }
      if (u.pathname === '/v1/consumer/cards') {
        return jsonRes({ cards: [] });
      }
      return jsonRes({ status: 'ok', version: 't', checked_at: '', checks: [] });
    }) as unknown as typeof fetch;
  });

  it(on ? 'exibe checkout quando payments.enabled está ligada' : 'bloqueia checkout quando payments.enabled está desligada', async () => {
    await renderRouter('app', { initialUrl: `/booking/payment?appointment_id=${APPT}&slug=salao-agata` });
    expect(await screen.findByTestId('screen-C11')).toBeTruthy();
    if (on) {
      expect(await screen.findByTestId('c11-pix-panel')).toBeTruthy();
    } else {
      expect(await screen.findByTestId('c11-psp-unavailable')).toBeTruthy();
    }
  });
});

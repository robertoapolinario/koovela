import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import * as paymentsSdk from '@koovela/sdk/payments';
import ConsumerSavedCardsMobile from '../app/perfil/pagamentos.tsx';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const REQ_ID = 'req_000001_0000001_0000001';
const APPT_ID = '01950000-0000-7000-8000-000000000095';

describe('T082/T083 Consumer Mobile — payment-request e revogação recorrente', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('payment-request carrega pedido pendente e gera Pix com Idempotency-Key', async () => {
    const getSpy = jest.spyOn(paymentsSdk, 'getPaymentRequest').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        appointment_id: APPT_ID,
        kind: 'remainder',
        state: 'pending',
        amount: { amount_cents: 6500, currency: 'BRL' },
        pay_path: `/pagamento-pedido/${REQ_ID}`,
      },
    } as never);
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { cards: [] },
    } as never);
    const paySpy = jest.spyOn(paymentsSdk, 'payPaymentRequest').mockResolvedValue({
      status: 201,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        payment_id: 'pay_1',
        state: 'pending',
        method: 'pix',
        amount: { amount_cents: 6500, currency: 'BRL' },
        pix: {
          copy_paste: '000201pix-request-mobile',
          expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        },
      },
    } as never);

    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });

    expect(await screen.findByTestId('screen-payment-request-mobile')).toBeTruthy();
    expect(await screen.findByTestId('prq-mob-amount')).toHaveTextContent(/65,00/);
    expect(getSpy).toHaveBeenCalledWith(REQ_ID);

    await act(async () => {
      await fireEvent.press(screen.getByTestId('prq-mob-generate-pix-btn'));
    });

    expect(paySpy).toHaveBeenCalledTimes(1);
    const [reqArg, bodyArg, optsArg] = paySpy.mock.calls[0]!;
    expect(reqArg).toBe(REQ_ID);
    expect(bodyArg).toEqual({ method: 'pix' });
    expect((optsArg?.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
    expect(await screen.findByTestId('prq-mob-pix-copy-paste')).toHaveTextContent(
      '000201pix-request-mobile',
    );
    expect(screen.getByTestId('prq-mob-pix-countdown')).toBeTruthy();
  });

  it('payment-request paga com cartão tokenizado (zero PAN/CVV) e exibe confirmação', async () => {
    jest.spyOn(paymentsSdk, 'getPaymentRequest').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        appointment_id: APPT_ID,
        kind: 'difference',
        state: 'pending',
        amount: { amount_cents: 3000, currency: 'BRL' },
        pay_path: `/pagamento-pedido/${REQ_ID}`,
      },
    } as never);
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { cards: [] },
    } as never);
    const paySpy = jest.spyOn(paymentsSdk, 'payPaymentRequest').mockResolvedValue({
      status: 201,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        payment_id: 'pay_2',
        state: 'approved',
        method: 'card',
        amount: { amount_cents: 3000, currency: 'BRL' },
      },
    } as never);

    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });
    await act(async () => {
      await fireEvent.press(await screen.findByTestId('prq-mob-tab-card'));
    });

    await fireEvent.changeText(screen.getByTestId('prq-mob-card-number'), '4111 1111 1111 4242');
    await fireEvent.changeText(screen.getByTestId('prq-mob-card-holder'), 'Maria Silva');
    await fireEvent.changeText(screen.getByTestId('prq-mob-card-expiry'), '12/30');
    await fireEvent.changeText(screen.getByTestId('prq-mob-card-cvv'), '737');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('prq-mob-pay-card-btn'));
    });

    expect(paySpy).toHaveBeenCalledTimes(1);
    const payload = paySpy.mock.calls[0]![1];
    const serialized = JSON.stringify(payload);
    expect(payload.method).toBe('card');
    expect(String(payload.card_token)).toMatch(/^tok_fake_visa_4242_/);
    expect(serialized).not.toContain('4111111111114242');
    expect(serialized).not.toContain('737');
    expect(await screen.findByTestId('prq-mob-paid')).toBeTruthy();
  });

  it('payment-request trata 404, pedido pago e erro 429', async () => {
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { cards: [] },
    } as never);
    jest.spyOn(paymentsSdk, 'getPaymentRequest').mockResolvedValueOnce({
      status: 404,
      headers: new Headers(),
      data: { code: 'payments.not_found' },
    } as never);

    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });
    expect(await screen.findByTestId('prq-mob-not-found')).toBeTruthy();

    jest.spyOn(paymentsSdk, 'getPaymentRequest').mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        appointment_id: APPT_ID,
        kind: 'remainder',
        state: 'paid',
        amount: { amount_cents: 3000, currency: 'BRL' },
        pay_path: `/pagamento-pedido/${REQ_ID}`,
      },
    } as never);
    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });
    expect(await screen.findByTestId('prq-mob-paid')).toBeTruthy();

    jest.spyOn(paymentsSdk, 'getPaymentRequest').mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      data: {
        request_id: REQ_ID,
        appointment_id: APPT_ID,
        kind: 'remainder',
        state: 'pending',
        amount: { amount_cents: 3000, currency: 'BRL' },
        pay_path: `/pagamento-pedido/${REQ_ID}`,
      },
    } as never);
    jest.spyOn(paymentsSdk, 'payPaymentRequest').mockResolvedValueOnce({
      status: 429,
      headers: new Headers(),
      data: { code: 'payments.card_attempts_limited' },
    } as never);
    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });
    await act(async () => {
      await fireEvent.press(await screen.findByTestId('prq-mob-generate-pix-btn'));
    });
    expect(await screen.findByTestId('prq-mob-error')).toHaveTextContent(/Limite de tentativas/i);
  });

  it('payment-request rotaciona Idempotency-Key e limpa estado ao trocar requestId', async () => {
    const REQ_2 = 'req_000002_0000002_0000002';
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { cards: [] },
    } as never);
    jest.spyOn(paymentsSdk, 'getPaymentRequest').mockImplementation(async (id: string) => ({
      status: 200,
      headers: new Headers(),
      data: {
        request_id: id,
        appointment_id: APPT_ID,
        kind: 'remainder',
        state: 'pending',
        amount: { amount_cents: id === REQ_2 ? 9500 : 6500, currency: 'BRL' },
        pay_path: `/pagamento-pedido/${id}`,
      },
    }) as never);

    const idemKeys: string[] = [];
    jest.spyOn(paymentsSdk, 'payPaymentRequest').mockImplementation(async (id, _body, opts) => {
      idemKeys.push((opts?.headers as Record<string, string>)['Idempotency-Key']!);
      return {
        status: 201,
        headers: new Headers(),
        data: {
          request_id: id,
          payment_id: `pay_${id}`,
          state: 'pending',
          method: 'pix',
          amount: { amount_cents: id === REQ_2 ? 9500 : 6500, currency: 'BRL' },
          pix: {
            copy_paste: `pix-${id}`,
            expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
          },
        },
      } as never;
    });

    await renderRouter('app', { initialUrl: `/booking/payment-request/${REQ_ID}` });
    expect(await screen.findByTestId('prq-mob-amount')).toHaveTextContent(/65,00/);
    await act(async () => {
      await fireEvent.press(screen.getByTestId('prq-mob-generate-pix-btn'));
    });
    expect(await screen.findByTestId('prq-mob-pix-copy-paste')).toHaveTextContent(`pix-${REQ_ID}`);

    await act(async () => {
      router.replace(`/booking/payment-request/${REQ_2}` as never);
    });
    expect(await screen.findByTestId('prq-mob-amount')).toHaveTextContent(/95,00/);
    expect(screen.queryByTestId('prq-mob-pix-copy-paste')).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('prq-mob-generate-pix-btn'));
    });
    expect(await screen.findByTestId('prq-mob-pix-copy-paste')).toHaveTextContent(`pix-${REQ_2}`);
    expect(idemKeys).toHaveLength(2);
    expect(idemKeys[0]).toBeTruthy();
    expect(idemKeys[1]).toBeTruthy();
    expect(idemKeys[0]).not.toBe(idemKeys[1]);
  });

  it('C10 revoga consentimento recorrente apenas em cartões com recorrência ativa', async () => {
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        cards: [
          {
            card_id: 'crd_with_rec',
            brand: 'Visa',
            last4: '4242',
            exp_month: 12,
            exp_year: 2030,
            is_expired: false,
            consent_purchase_at: '2026-01-01T00:00:00.000Z',
            consent_fee_at: null,
            consent_recurring_at: '2026-01-02T00:00:00.000Z',
          },
          {
            card_id: 'crd_no_rec',
            brand: 'Mastercard',
            last4: '5555',
            exp_month: 12,
            exp_year: 2030,
            is_expired: false,
            consent_purchase_at: '2026-01-01T00:00:00.000Z',
            consent_fee_at: null,
            consent_recurring_at: null,
          },
        ],
      },
    } as never);

    const revokeSpy = jest.spyOn(paymentsSdk, 'revokeRecurringCardConsent').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { card_id: 'crd_with_rec', consent: 'recurring', revoked: true },
    } as never);

    await render(<ConsumerSavedCardsMobile />);
    expect(await screen.findByTestId('c10-revoke-recurring-crd_with_rec')).toBeTruthy();
    expect(screen.queryByTestId('c10-revoke-recurring-crd_no_rec')).toBeNull();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('c10-revoke-recurring-crd_with_rec'));
    });

    expect(revokeSpy).toHaveBeenCalledWith('crd_with_rec');
    expect(await screen.findByTestId('c10-notice')).toHaveTextContent(/revogado/i);
    expect(screen.queryByTestId('c10-revoke-recurring-crd_with_rec')).toBeNull();
  });

  it('C10 exibe erro quando revokeRecurringCardConsent falha e mantém botão disponível', async () => {
    jest.spyOn(paymentsSdk, 'listSavedCards').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        cards: [
          {
            card_id: 'crd_fail',
            brand: 'Visa',
            last4: '4242',
            exp_month: 12,
            exp_year: 2030,
            is_expired: false,
            consent_purchase_at: '2026-01-01T00:00:00.000Z',
            consent_fee_at: null,
            consent_recurring_at: '2026-01-02T00:00:00.000Z',
          },
        ],
      },
    } as never);
    jest.spyOn(paymentsSdk, 'revokeRecurringCardConsent').mockResolvedValue({
      status: 500,
      headers: new Headers(),
      data: { code: 'internal_error' },
    } as never);

    await render(<ConsumerSavedCardsMobile />);
    await act(async () => {
      await fireEvent.press(await screen.findByTestId('c10-revoke-recurring-crd_fail'));
    });

    expect(await screen.findByTestId('c10-error')).toBeTruthy();
    expect(screen.getByTestId('c10-revoke-recurring-crd_fail')).toBeTruthy();
  });
});

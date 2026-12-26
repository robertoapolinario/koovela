import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as appointmentsSdk from '@koovela/sdk/appointments';
import * as paymentsSdk from '@koovela/sdk/payments';
import * as expoRouter from 'expo-router';
import ProAgendaScreen from '../app/(tabs)/agenda.tsx';
import ProOnSitePaymentScreen from '../app/agenda/payment.tsx';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

let mockParams: { appointment_id?: string } = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useLocalSearchParams: () => mockParams,
}));

jest.mock('../src/offline/agenda-store.ts', () => ({
  flushOfflineQueue: async () => ({ synced: 0, conflicts: 0 }),
  getOfflineAgendaStorage: async () => ({
    saveCachedAgenda: async () => undefined,
    loadCachedAgenda: async () => null,
    listQueuedCommands: async () => [],
  }),
}));

const APPT = '01950000-0000-7000-8000-000000000301';
const reply = (status: number, data: unknown) => ({ status, headers: new Headers(), data }) as never;
const RECORDED = reply(201, {
  payment_id: 'pay_1',
  appointment_id: APPT,
  state: 'approved',
  method: 'on_site_pix',
  amount: { amount_cents: 12050, currency: 'BRL' },
});

async function press(testID: string) {
  await act(async () => {
    await fireEvent.press(screen.getByTestId(testID));
  });
}

const keyOf = (call: readonly unknown[]) =>
  (call[2] as { headers: Record<string, string> }).headers['Idempotency-Key'];

describe('K02 — Pagamento no local e pedido pelo app (T038/T080)', () => {
  let recordSpy: jest.SpyInstance;
  let requestSpy: jest.SpyInstance;
  let voidSpy: jest.SpyInstance;

  beforeEach(() => {
    mockParams = { appointment_id: APPT };
    recordSpy = jest.spyOn(paymentsSdk, 'recordOnSitePayment').mockResolvedValue(RECORDED);
    requestSpy = jest.spyOn(paymentsSdk, 'createPaymentRequest');
    voidSpy = jest.spyOn(paymentsSdk, 'voidOnSitePayment');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('registra o pagamento do atendimento na API e permite anular', async () => {
    voidSpy.mockResolvedValue(reply(200, { payment_id: 'pay_1', voided_at: '2026-12-26T12:00:00.000Z', voided_by: 'staff-1' }));
    await render(<ProOnSitePaymentScreen />);

    expect(screen.queryByTestId('k02-payment-void')).toBeNull();
    await press('k02-choice-on_site_pix');
    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), '120,50');
    await press('k02-payment-record');

    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(recordSpy).toHaveBeenCalledWith(
      APPT,
      { method: 'on_site_pix', amount: { amount_cents: 12050, currency: 'BRL' } },
      { headers: { 'Idempotency-Key': expect.stringMatching(/.{16,}/) } },
    );
    expect(screen.getByTestId('k02-payment-status')).toHaveTextContent(/Pix direto.*120,50 registrado/);

    await press('k02-payment-void');
    expect(voidSpy).toHaveBeenCalledWith('pay_1');
    expect(screen.getByTestId('k02-payment-status')).toHaveTextContent(/anulado/);
    expect(screen.queryByTestId('k02-payment-void')).toBeNull();
  });

  it('envia o pedido de pagamento pelo app com o tipo escolhido', async () => {
    requestSpy.mockResolvedValue(reply(201, { request_id: 'req_1', pay_path: '/pagamento-pedido/req_1' }));
    await render(<ProOnSitePaymentScreen />);

    await press('k02-choice-difference');
    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), '30');
    await press('k02-payment-request');

    expect(requestSpy).toHaveBeenCalledWith({
      appointment_id: APPT,
      kind: 'difference',
      amount: { amount_cents: 3000, currency: 'BRL' },
    });
    expect(recordSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('k02-payment-status')).toHaveTextContent(/30 enviado ao cliente/);
  });

  it('não mostra sucesso quando a API recusa, e repete a mesma tentativa com a mesma chave', async () => {
    recordSpy
      .mockRejectedValueOnce(new Error('rede'))
      .mockResolvedValueOnce(reply(422, { code: 'payments.amount_invalid', detail: 'Valor acima do devido.' }))
      .mockResolvedValue(RECORDED);
    await render(<ProOnSitePaymentScreen />);
    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), '100,00');

    await press('k02-payment-record');
    expect(screen.getByTestId('k02-payment-error')).toHaveTextContent(/Tente novamente/);
    expect(screen.queryByTestId('k02-payment-status')).toBeNull();

    await press('k02-payment-record');
    expect(screen.getByTestId('k02-payment-error')).toHaveTextContent('Valor acima do devido.');
    expect(screen.queryByTestId('k02-payment-status')).toBeNull();
    expect(keyOf(recordSpy.mock.calls[1]!)).toBe(keyOf(recordSpy.mock.calls[0]!));

    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), '90,00');
    await press('k02-payment-record');
    expect(keyOf(recordSpy.mock.calls[2]!)).not.toBe(keyOf(recordSpy.mock.calls[0]!));
    expect(screen.queryByTestId('k02-payment-error')).toBeNull();
  });

  it.each(['', '0', 'abc'])('valor inválido (%p) não chama a API', async (value) => {
    await render(<ProOnSitePaymentScreen />);
    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), value);
    await press('k02-payment-record');
    await press('k02-payment-request');
    expect(screen.getByTestId('k02-payment-error')).toHaveTextContent(/maior que zero/);
    expect(recordSpy).not.toHaveBeenCalled();
    expect(requestSpy).not.toHaveBeenCalled();
  });

  it('sem atendimento não registra nem cobra', async () => {
    mockParams = {};
    await render(<ProOnSitePaymentScreen />);
    await fireEvent.changeText(screen.getByTestId('k02-payment-amount'), '100,00');
    await press('k02-payment-record');
    expect(screen.getByTestId('k02-payment-error')).toHaveTextContent(/Abra o atendimento/);
    expect(recordSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('k02-payment-status')).toBeNull();
  });

  it('o detalhe do atendimento em andamento abre o pagamento desse atendimento', async () => {
    const item = {
      appointment_id: APPT,
      service_name: 'Corte',
      state: 'EM_ATENDIMENTO',
      start_at: '2026-12-26T12:00:00.000Z',
    };
    jest
      .spyOn(appointmentsSdk, 'getMyAgenda')
      .mockResolvedValue(reply(200, { professional_id: 'p', synced_at: '2026-12-26T12:00:00.000Z', items: [item] }));
    await render(<ProAgendaScreen />);
    await screen.findByTestId('k01-item');
    await press('k01-item');
    await press('k02-payment');
    expect(expoRouter.router.push).toHaveBeenCalledWith(`/agenda/payment?appointment_id=${APPT}`);
  });
});

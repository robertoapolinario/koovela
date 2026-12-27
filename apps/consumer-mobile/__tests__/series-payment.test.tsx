import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import * as appointmentsSdk from '@koovela/sdk/appointments';
import * as seriesSdk from '@koovela/sdk/series';
import * as paymentSdk from '@koovela/sdk/series-payment';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('react-native-webview', () => ({ WebView: () => null }));

const APPT = '01950000-0000-7000-8000-000000000091';
const SERIES = '01950000-0000-7000-8000-000000000079';
const OLD = '01950000-0000-7000-8000-0000000000a1';
const NEW = '01950000-0000-7000-8000-0000000000a2';
const press = (el: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    await fireEvent.press(el);
  });

const series = {
  series_id: SERIES,
  state: 'awaiting_payment',
  rule: { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'package', package_account_id: OLD },
  local_time: '18:30',
  occurrences: [1, 2, 3, 4].map((n) => ({ sequence: n, planned_start: `2026-01-0${n}T13:00:00.000Z`, state: 'materialized', appointment_id: APPT })),
  display: { business_name: 'Salão Ágata', business_slug: 'salao-agata', service_name: 'Fisioterapia', professional_name: 'Paulo Nunes', deposit: { amount_cents: 3600, currency: 'BRL' } },
};

beforeEach(() => {
  jest.spyOn(paymentSdk, 'loadSeriesPackages').mockResolvedValue([
    { account_id: OLD, name: 'Fisioterapia 5', available: 0 },
    { account_id: NEW, name: 'Fisioterapia 10', available: 10 },
  ]);
  jest.spyOn(paymentSdk, 'loadSeriesCard').mockResolvedValue({ brand: 'Visa', last4: '4417' });
});
afterEach(() => jest.restoreAllMocks());

describe('séries no app do consumidor (013, T048; REQ-SER-004/044)', () => {
  it('C14 mostra o fim do pacote e só troca para o sinal com a autorização', async () => {
    jest.spyOn(seriesSdk, 'listMySeries').mockResolvedValue({ status: 200, data: { items: [series] } } as never);
    const command = jest.spyOn(seriesSdk, 'seriesCommand').mockResolvedValue({ status: 200, data: series } as never);
    await renderRouter('app', { initialUrl: '/series' });

    expect(await screen.findByText('Fisioterapia · Salão Ágata')).toBeTruthy();
    expect(screen.getByTestId('c14-progress')).toHaveTextContent('4 de 10 sessões');
    expect(await screen.findByTestId('c14-package-left')).toHaveTextContent('Pacote sem sessões');
    expect(screen.getByTestId('c14-payment-notice')).toHaveTextContent(/Seu pacote acabou/);
    expect(await screen.findByText('Fisioterapia 10: 10 sessões restantes')).toBeTruthy();

    await press(await screen.findByText(/36,00 no Visa •••• 4417 por vez/));
    await press(screen.getByTestId('c14-payment-save'));
    expect(command).not.toHaveBeenCalled();
    await press(screen.getByTestId('c14-payment-authorize'));
    await press(screen.getByTestId('c14-payment-save'));
    await waitFor(() => expect(command).toHaveBeenCalledWith(SERIES, 'change-payment', { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true }, expect.anything()));
    expect(screen.queryByTestId('c14-payment-form')).toBeNull();
  });

  it('C12 abre "Repetir este agendamento" e cria a série com o pacote escolhido', async () => {
    jest.spyOn(seriesSdk, 'listMySeries').mockResolvedValue({ status: 200, data: { items: [] } } as never);
    jest.spyOn(appointmentsSdk, 'getMyAppointment').mockResolvedValue({
      status: 200,
      data: {
        appointment_id: APPT,
        state: 'CONFIRMADO',
        service_name: 'Fisioterapia',
        business: { name: 'Salão Ágata', slug: 'salao-agata' },
        branch: { name: 'Centro' },
        professional: { display_name: 'Paulo Nunes' },
        start_at: '2030-08-12T13:00:00.000Z',
        allowed_actions: [],
      },
    } as never);
    const create = jest.spyOn(seriesSdk, 'createSeriesFromAppointment').mockResolvedValue({ status: 201, data: series } as never);
    await renderRouter('app', { initialUrl: `/appointments/${APPT}` });

    expect(await screen.findByTestId('c12-repeat-open')).toHaveTextContent('Repetir este agendamento');
    expect(screen.queryByText('Toda semana')).toBeNull();
    await press(screen.getByTestId('c12-repeat-open'));
    await press(screen.getByText('Toda semana'));
    await press(await screen.findByText('Fisioterapia 10 (10 disponíveis)'));
    expect(screen.queryByText(/Fisioterapia 5/)).toBeNull();
    await press(screen.getByTestId('c12-repeat-confirm'));
    expect(create).toHaveBeenCalledWith(APPT, { frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'package', package_account_id: NEW }, expect.anything());
  });

  it('C14 autoriza cartão salvo sem recorrência antes de trocar para o sinal', async () => {
    jest.spyOn(paymentSdk, 'loadSeriesCard').mockResolvedValue(null);
    jest.spyOn(paymentSdk, 'loadSeriesCards').mockResolvedValue([{ card_id: 'crd_mob_1', brand: 'Mastercard', last4: '3321', consent_recurring_at: null }]);
    const grant = jest.spyOn(paymentSdk, 'authorizeCardForRecurring').mockResolvedValue({ ok: true, consent_recurring_at: '2026-12-26T12:00:00.000Z' });
    jest.spyOn(seriesSdk, 'listMySeries').mockResolvedValue({ status: 200, data: { items: [series] } } as never);
    const command = jest.spyOn(seriesSdk, 'seriesCommand').mockResolvedValue({ status: 200, data: series } as never);

    await renderRouter('app', { initialUrl: '/series' });
    expect(await screen.findByTestId('c14-authorize-saved-card')).toBeTruthy();
    expect(screen.getByText('Mastercard •••• 3321')).toBeTruthy();
    await press(screen.getByTestId('c14-authorize-card-btn'));
    await waitFor(() => expect(grant).toHaveBeenCalledWith('crd_mob_1'));
    expect(await screen.findByTestId('c14-authorize-notice')).toBeTruthy();
    await press(screen.getByTestId('c14-payment-save'));
    await waitFor(() => expect(command).toHaveBeenCalledWith(SERIES, 'change-payment', { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true }, expect.anything()));
  });
});

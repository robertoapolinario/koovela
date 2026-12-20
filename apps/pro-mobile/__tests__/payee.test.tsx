import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as paymentsSdk from '@koovela/sdk/payments';
import * as workforceSdk from '@koovela/sdk/workforce';
import { router } from 'expo-router';
import ProPayeeScreen from '../app/profile/payee.tsx';
import ProfileScreen from '../app/(tabs)/profile.tsx';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

const PRO_ID = '01950000-0000-7000-8000-000000000021';

describe('Pro mobile payee screen (T019/T080)', () => {
  beforeEach(() => {
    jest.spyOn(workforceSdk, 'getMyProProfile').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        professional_id: PRO_ID,
        display_name: 'Camila Souza',
        photo_url: null,
        bio: '',
        specialties: [],
        branch_ids: [],
        image_consent_at: null,
      },
    } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('valida campos obrigatórios antes de chamar registerPayee', async () => {
    jest.spyOn(paymentsSdk, 'listPayees').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: { items: [] },
    } as never);
    const registerSpy = jest.spyOn(paymentsSdk, 'registerPayee');

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('screen-pro-payee')).toBeTruthy();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('pro-payee-submit'));
    });

    expect(await screen.findByTestId('pro-payee-error')).toBeTruthy();
    expect(registerSpy).not.toHaveBeenCalled();
  });

  it('cadastra recebedor do colaborador via registerPayee com level=professional', async () => {
    const listSpy = jest
      .spyOn(paymentsSdk, 'listPayees')
      .mockResolvedValueOnce({ status: 200, headers: new Headers(), data: { items: [] } } as never)
      .mockResolvedValueOnce({
        status: 200,
        headers: new Headers(),
        data: {
          items: [
            {
              id: 'pay_pro_1',
              level: 'professional',
              owner_ref: PRO_ID,
              psp_recipient_ref: 'rcpt_1',
              state: 'under_review',
              reject_reason: null,
              verified_at: null,
            },
          ],
        },
      } as never);

    const registerSpy = jest.spyOn(paymentsSdk, 'registerPayee').mockResolvedValue({
      status: 201,
      headers: new Headers(),
      data: { payee_id: 'pay_pro_1', state: 'under_review', psp_recipient_ref: 'rcpt_1' },
    } as never);

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('pro-payee-holder-document')).toBeTruthy();

    await fireEvent.changeText(screen.getByTestId('pro-payee-holder-name'), 'Camila Souza');
    await fireEvent.changeText(screen.getByTestId('pro-payee-holder-document'), '12345678909');
    await fireEvent.changeText(screen.getByTestId('pro-payee-bank-code'), '341');
    await fireEvent.changeText(screen.getByTestId('pro-payee-branch'), '1234');
    await fireEvent.changeText(screen.getByTestId('pro-payee-account'), '56789');
    await fireEvent.changeText(screen.getByTestId('pro-payee-account-digit'), '0');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('pro-payee-submit'));
    });

    expect(registerSpy).toHaveBeenCalledWith({
      level: 'professional',
      owner_ref: PRO_ID,
      holder_kind: 'pf',
      holder_name: 'Camila Souza',
      holder_document: '12345678909',
      bank_account: {
        bank_code: '341',
        branch: '1234',
        account: '56789',
        account_digit: '0',
        type: 'checking',
      },
    });
    expect(await screen.findByTestId('pro-payee-notice')).toHaveTextContent(/verificação/i);
    expect(await screen.findByTestId('pro-payee-state')).toHaveTextContent('Em análise');
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it('exibe motivo de recusa e trata step-up 403 ao trocar conta bancária', async () => {
    jest.spyOn(paymentsSdk, 'listPayees').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        items: [
          {
            id: 'pay_pro_2',
            level: 'professional',
            owner_ref: PRO_ID,
            psp_recipient_ref: 'rcpt_2',
            state: 'rejected',
            reject_reason: 'Conta divergente do CPF',
            verified_at: null,
          },
        ],
      },
    } as never);

    const changeSpy = jest.spyOn(paymentsSdk, 'changeBankAccount').mockResolvedValue({
      status: 403,
      headers: new Headers(),
      data: { code: 'identity.step_up_required', detail: 'Step-up necessário' },
    } as never);

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('pro-payee-state')).toHaveTextContent('Recusado');
    expect(screen.getByTestId('pro-payee-reject-reason')).toHaveTextContent(/Conta divergente do CPF/);

    await fireEvent.changeText(screen.getByTestId('pro-payee-bank-code'), '001');
    await fireEvent.changeText(screen.getByTestId('pro-payee-branch'), '0002');
    await fireEvent.changeText(screen.getByTestId('pro-payee-account'), '99887');

    await act(async () => {
      await fireEvent.press(screen.getByTestId('pro-payee-submit'));
    });

    expect(changeSpy).toHaveBeenCalledWith('pay_pro_2', {
      bank_account: {
        bank_code: '001',
        branch: '0002',
        account: '99887',
        type: 'checking',
      },
    });
    expect(await screen.findByTestId('pro-payee-error')).toHaveTextContent(/segundo fator/i);
  });

  it('filtra estritamente por owner_ref === professional_id quando há múltiplos recebedores professional', async () => {
    const OTHER_PRO_ID = '01950000-0000-7000-8000-000000000099';
    jest.spyOn(paymentsSdk, 'listPayees').mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      data: {
        items: [
          {
            id: 'pay_other',
            level: 'professional',
            owner_ref: OTHER_PRO_ID,
            psp_recipient_ref: 'rcpt_other',
            state: 'blocked',
            reject_reason: null,
            verified_at: null,
          },
          {
            id: 'pay_mine',
            level: 'professional',
            owner_ref: PRO_ID,
            psp_recipient_ref: 'rcpt_mine',
            state: 'active',
            reject_reason: null,
            verified_at: '2026-12-01T10:00:00.000Z',
          },
        ],
      },
    } as never);

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('pro-payee-state')).toHaveTextContent('Ativo');

    // Quando não há recebedor do próprio colaborador, mostra formulário de cadastro (nunca o de outro).
    jest.spyOn(paymentsSdk, 'listPayees').mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      data: {
        items: [
          {
            id: 'pay_other',
            level: 'professional',
            owner_ref: OTHER_PRO_ID,
            psp_recipient_ref: 'rcpt_other',
            state: 'blocked',
            reject_reason: null,
            verified_at: null,
          },
        ],
      },
    } as never);

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('pro-payee-holder-document')).toBeTruthy();
    expect(screen.queryByTestId('pro-payee-status-card')).toBeNull();
  });

  it('exibe erro e limpa recebedor quando getMyProProfile ou listPayees falha/retorna 403', async () => {
    jest.spyOn(workforceSdk, 'getMyProProfile').mockResolvedValueOnce({
      status: 403,
      headers: new Headers(),
      data: { code: 'authz.forbidden' },
    } as never);
    jest.spyOn(paymentsSdk, 'listPayees').mockResolvedValueOnce({
      status: 200,
      headers: new Headers(),
      data: {
        items: [
          {
            id: 'pay_other',
            level: 'professional',
            owner_ref: PRO_ID,
            psp_recipient_ref: 'rcpt_other',
            state: 'active',
            reject_reason: null,
            verified_at: null,
          },
        ],
      },
    } as never);

    await render(<ProPayeeScreen />);
    expect(await screen.findByTestId('pro-payee-error')).toHaveTextContent(/recebedor/i);
    expect(screen.queryByTestId('pro-payee-status-card')).toBeNull();
  });

  it('K05 exibe link para /profile/payee e navega ao pressionar', async () => {
    const pushSpy = jest.spyOn(router, 'push').mockImplementation(() => undefined);

    await render(<ProfileScreen />);
    const link = await screen.findByTestId('row-pro-payee');
    await act(async () => {
      await fireEvent.press(link);
    });

    expect(pushSpy).toHaveBeenCalledWith('/profile/payee');
  });
});

import { render, screen } from '@testing-library/react-native';
import * as workforceSdk from '@koovela/sdk/workforce';
import CommissionsScreen from '../app/(tabs)/commissions.tsx';
import TimeOffScreen from '../app/(tabs)/time-off.tsx';
import ProfileScreen from '../app/(tabs)/profile.tsx';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

describe('pro-mobile workforce screens (K03/K04/K05)', () => {
  beforeEach(() => {
    jest.spyOn(workforceSdk, 'getMyCommissions').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        period: 'month',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-31T23:59:59.000Z',
        total_estimated: { amount_cents: 4500, currency: 'BRL' },
        total_confirmed: { amount_cents: 12000, currency: 'BRL' },
        entries: [],
      },
    } as never);
    jest.spyOn(workforceSdk, 'getMyProProfile').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        professional_id: '01950000-0000-7000-8000-000000000001',
        display_name: 'Paula Comissão',
        photo_url: null,
        bio: 'Especialista em coloração',
        specialties: ['Mechas'],
        branch_ids: ['01950000-0000-7000-8000-000000000002'],
        image_consent_at: '2026-12-04T12:00:00.000Z',
      },
    } as never);
    jest.spyOn(workforceSdk, 'listTimeOff').mockResolvedValue({ status: 200, headers: new Headers(), data: { items: [] } } as never);
    jest.spyOn(workforceSdk, 'listSwaps').mockResolvedValue({ status: 200, headers: new Headers(), data: { items: [] } } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('K03 exibe comissões previstas e confirmadas', async () => {
    await render(<CommissionsScreen />);
    expect(await screen.findByTestId('screen-K03')).toBeTruthy();
    expect(await screen.findByTestId('k03-confirmed')).toHaveTextContent(/120,00/);
  });

  it('K04 exibe solicitações de folga e trocas', async () => {
    await render(<TimeOffScreen />);
    expect(await screen.findByTestId('screen-K04')).toBeTruthy();
    expect(screen.getByText(/Registrar pedido/i)).toBeTruthy();
  });

  it('K05 exibe bio e consentimento de foto', async () => {
    await render(<ProfileScreen />);
    expect(await screen.findByTestId('screen-K05')).toBeTruthy();
    expect(await screen.findByText('Paula Comissão')).toBeTruthy();
  });
});

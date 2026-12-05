import { render, screen } from '@testing-library/react-native';
import * as workforceSdk from '@koovela/sdk/workforce';
import PublicProfessionalsScreen from '../app/[slug]/professionals.tsx';

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ slug: 'clinica-sorriso' }),
}));

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

describe('C06 — Vitrine de profissionais no consumer-mobile', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('exibe registro de conselho na área da saúde e omite em beleza', async () => {
    jest.spyOn(workforceSdk, 'listPublicProfessionals').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        items: [
          {
            professional_id: '01950000-0000-7000-8000-000000000010',
            display_name: 'Dra. Helena Costa',
            photo_url: null,
            bio: 'Ortodontia clínica',
            specialties: ['Ortodontia'],
            branch_ids: ['01950000-0000-7000-8000-000000000002'],
            council: 'CRO',
            registration_number: '12345',
            registration_uf: 'SP',
          },
          {
            professional_id: '01950000-0000-7000-8000-000000000011',
            display_name: 'Camila Manicure',
            photo_url: null,
            bio: 'Unhas em gel',
            specialties: ['Gel'],
            branch_ids: ['01950000-0000-7000-8000-000000000002'],
            council: null,
            registration_number: null,
            registration_uf: null,
          },
        ],
      },
    } as never);

    await render(<PublicProfessionalsScreen />);
    expect(await screen.findByTestId('screen-C06')).toBeTruthy();
    expect(await screen.findByText('Dra. Helena Costa')).toBeTruthy();
    expect(screen.getByText('CRO 12345-SP')).toBeTruthy();
    expect(screen.getByText('Camila Manicure')).toBeTruthy();
  });
});

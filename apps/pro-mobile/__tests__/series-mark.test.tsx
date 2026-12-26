import { render, screen } from '@testing-library/react-native';
import * as appointmentsSdk from '@koovela/sdk/appointments';
import * as seriesSdk from '@koovela/sdk/series';
import ProAgendaScreen from '../app/(tabs)/agenda.tsx';
import * as store from '../src/offline/agenda-store.ts';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

const APPT = '01950000-0000-7000-8000-000000000091';
const agenda = {
  status: 200,
  data: {
    professional_id: '01950000-0000-7000-8000-000000000021',
    synced_at: '2026-08-10T12:00:00.000Z',
    items: [{ appointment_id: APPT, state: 'CONFIRMADO', service_name: 'Escova', start_at: '2026-08-10T14:00:00.000Z', end_at: '2026-08-10T14:40:00.000Z', consumer_display_name: 'Ana' }],
  },
};

describe('K01 com a marca da série (013, T048; REQ-SER-051)', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    [10, 'Escova · série 3/10'],
    [null, 'Escova · série, 3ª vez'],
  ])('com total %s mostra "%s" e guarda a marca no cache sem rede', async (occurrence_count, text) => {
    const storage = store.createMemoryAgendaStorage();
    const save = jest.spyOn(storage, 'saveCachedAgenda');
    jest.spyOn(store, 'getOfflineAgendaStorage').mockResolvedValue(storage);
    jest.spyOn(appointmentsSdk, 'getMyAgenda').mockResolvedValue(agenda as never);
    jest.spyOn(seriesSdk, 'listMySeriesMarks').mockResolvedValue({ status: 200, data: { items: [{ appointment_id: APPT, series_id: APPT, sequence: 3, occurrence_count }] } } as never);
    await render(<ProAgendaScreen />);
    expect(await screen.findByText(text)).toBeTruthy();
    expect(save.mock.calls.at(-1)?.[2][0]).toMatchObject({ series_mark: { sequence: 3, occurrence_count } });
  });

  it('sem a consulta das séries a agenda aparece igual', async () => {
    jest.spyOn(appointmentsSdk, 'getMyAgenda').mockResolvedValue(agenda as never);
    jest.spyOn(seriesSdk, 'listMySeriesMarks').mockRejectedValue(new Error('offline'));
    await render(<ProAgendaScreen />);
    expect(await screen.findByText('Escova')).toBeTruthy();
  });
});

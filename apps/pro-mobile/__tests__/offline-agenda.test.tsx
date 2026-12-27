import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as appointmentsSdk from '@koovela/sdk/appointments';
import ProAgendaScreen from '../app/(tabs)/agenda.tsx';
import { createMemoryAgendaStorage, flushOfflineQueue } from '../src/offline/agenda-store.ts';

jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaView: View };
});

const PRO = '01950000-0000-7000-8000-000000000021';
const APPT = '01950000-0000-7000-8000-000000000091';

describe('pro-mobile agenda 7 dias & fila offline (K01/K02)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sincroniza fila offline idempotente e descarta item quando ocorre conflito definitivo', async () => {
    const storage = createMemoryAgendaStorage();
    await storage.enqueueCommand({
      idempotency_key: 'k-ok',
      appointment_id: APPT,
      action: 'check_in',
      recorded_at: '2026-08-10T14:00:00.000Z',
      created_at: '2026-08-10T14:00:00.000Z',
    });
    await storage.enqueueCommand({
      idempotency_key: 'k-conflict',
      appointment_id: APPT,
      action: 'check_out',
      recorded_at: '2026-08-10T14:30:00.000Z',
      created_at: '2026-08-10T14:30:00.000Z',
    });

    jest.spyOn(appointmentsSdk, 'checkInAppointment').mockResolvedValue({ status: 200, data: {} } as never);
    jest.spyOn(appointmentsSdk, 'checkOutAppointment').mockResolvedValue({ status: 409, data: {} } as never);

    const res = await flushOfflineQueue(storage);
    expect(res).toEqual({ synced: 1, conflicts: 1 });
    expect(await storage.listQueuedCommands()).toHaveLength(0);
  });

  it('K01 exibe itens da agenda e K02 abre ações de check-in', async () => {
    jest.spyOn(appointmentsSdk, 'getMyAgenda').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        professional_id: PRO,
        synced_at: '2026-08-10T12:00:00.000Z',
        items: [
          {
            appointment_id: APPT,
            branch_id: '01950000-0000-7000-8000-000000000002',
            item_kind: 'service',
            item_id: '01950000-0000-7000-8000-000000000011',
            state: 'CONFIRMADO',
            service_name: 'Barba Completa',
            professional: { professional_id: PRO, display_name: 'Carlos' },
            start_at: '2026-08-10T14:00:00.000Z',
            end_at: '2026-08-10T14:30:00.000Z',
            timezone: 'America/Sao_Paulo',
            allowed_actions: [],
            consumer_id: '01950000-0000-7000-8000-000000000077',
            consumer_display_name: 'João',
            origin: 'manual',
            channel: 'staff_panel',
            consumer_chose_professional: true,
            note: 'Chega pontualmente',
          },
        ],
      },
    } as never);
    const ciSpy = jest.spyOn(appointmentsSdk, 'checkInAppointment').mockResolvedValue({
      status: 200,
      headers: new Headers(),
      data: {
        appointment_id: APPT,
        branch_id: '01950000-0000-7000-8000-000000000002',
        item_kind: 'service',
        item_id: '01950000-0000-7000-8000-000000000011',
        state: 'EM_ATENDIMENTO',
        service_name: 'Barba Completa',
        professional: { professional_id: PRO, display_name: 'Carlos' },
        start_at: '2026-08-10T14:00:00.000Z',
        end_at: '2026-08-10T14:30:00.000Z',
        timezone: 'America/Sao_Paulo',
        allowed_actions: [],
        consumer_id: '01950000-0000-7000-8000-000000000077',
        consumer_display_name: 'João',
        origin: 'manual',
        channel: 'staff_panel',
        consumer_chose_professional: true,
        note: 'Chega pontualmente',
      },
    } as never);

    await render(<ProAgendaScreen />);
    const item = await screen.findByTestId('k01-item');
    expect(item).toHaveTextContent(/Barba Completa/);

    await act(async () => {
      await fireEvent.press(item);
    });
    expect(await screen.findByTestId('k02-card')).toBeTruthy();

    await act(async () => {
      await fireEvent.press(screen.getByTestId('k02-checkin'));
    });
    await waitFor(() => expect(ciSpy).toHaveBeenCalled());
  });

  it('K01 lê o cache offline com a mesma chave usada ao salvar', async () => {
    const agendaPayload = {
      status: 200,
      headers: new Headers(),
      data: {
        professional_id: PRO,
        synced_at: '2026-08-10T12:00:00.000Z',
        items: [
          {
            appointment_id: APPT,
            branch_id: '01950000-0000-7000-8000-000000000002',
            item_kind: 'service',
            item_id: '01950000-0000-7000-8000-000000000011',
            state: 'CONFIRMADO',
            service_name: 'Barba Completa',
            professional: { professional_id: PRO, display_name: 'Carlos' },
            start_at: '2026-08-10T14:00:00.000Z',
            end_at: '2026-08-10T14:30:00.000Z',
            timezone: 'America/Sao_Paulo',
            allowed_actions: [],
            consumer_id: '01950000-0000-7000-8000-000000000077',
            consumer_display_name: 'João',
            origin: 'manual',
            channel: 'staff_panel',
            consumer_chose_professional: true,
            note: null,
          },
        ],
      },
    };
    const spy = jest.spyOn(appointmentsSdk, 'getMyAgenda').mockResolvedValueOnce(agendaPayload as never);
    const first = await render(<ProAgendaScreen />);
    expect(await screen.findByTestId('k01-item')).toHaveTextContent(/Barba Completa/);
    await first.unmount();

    spy.mockRejectedValueOnce(new Error('offline'));
    await render(<ProAgendaScreen />);
    expect(await screen.findByTestId('k01-offline-banner')).toBeTruthy();
    expect(await screen.findByTestId('k01-item')).toHaveTextContent(/Barba Completa/);
  });
});

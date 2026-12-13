import { describe, expect, it } from 'vitest';
import { NotificationDispatcher } from './dispatch.js';
import type { EmailSender } from '@koovela/platform-email';
import type { SmsProvider, SmsMessage } from '@koovela/platform-sms';
import { FakePushProvider } from '@koovela/platform-push';
import { FakeWhatsAppProvider } from '@koovela/platform-whatsapp';

function makeFakes() {
  const sentSms: SmsMessage[] = [];
  const email: EmailSender = { name: 'fake', send: async () => ({ id: 'fake-email' }) };
  const sms: SmsProvider = {
    name: 'fake',
    send: async (msg) => {
      sentSms.push(msg);
      return { provider: 'fake', providerMessageId: 'fake-sms' };
    },
  };
  return { email, sms, sentSms };
}

describe('NotificationDispatcher idempotency and out-of-order events (T006)', () => {
  it('does not duplicate notification when the same event is replayed (REQ-NOT-031, SC-004)', async () => {
    const { email, sms, sentSms } = makeFakes();
    const push = new FakePushProvider();
    const whatsapp = new FakeWhatsAppProvider(false);

    const dispatcher = new NotificationDispatcher({
      email,
      sms,
      push,
      whatsapp,
      getAppointmentState: async () => 'confirmed',
    });

    const event = {
      eventId: 'evt-1',
      tenantId: 'tenant-1',
      recipientId: 'consumer-1',
      typeCode: 'appointment_confirmed',
      appointmentId: 'appt-1',
      expectedState: 'confirmed' as const,
      variables: {
        consumerName: 'Maria',
        businessName: 'Salão Bela',
        serviceName: 'Corte',
        dateTime: '15/12 às 14:00',
        manageUrl: 'https://koovela.com/a/tok123',
      },
      destinations: {
        sms: '+5511999999999',
        email: 'maria@example.com',
      },
    };

    const first = await dispatcher.dispatch(event);
    const second = await dispatcher.dispatch(event);

    expect(first.dispatched).toBe(true);
    expect(second.dispatched).toBe(false);
    expect(second.reason).toBe('duplicate_idempotency_key');
    expect(sentSms.length).toBe(1);
  });

  it('skips sending confirmed notification if appointment is already cancelled (out-of-order)', async () => {
    const { email, sms, sentSms } = makeFakes();
    const push = new FakePushProvider();
    const whatsapp = new FakeWhatsAppProvider(false);

    const dispatcher = new NotificationDispatcher({
      email,
      sms,
      push,
      whatsapp,
      getAppointmentState: async () => 'cancelled',
    });

    const result = await dispatcher.dispatch({
      eventId: 'evt-2',
      tenantId: 'tenant-1',
      recipientId: 'consumer-1',
      typeCode: 'appointment_confirmed',
      appointmentId: 'appt-2',
      expectedState: 'confirmed',
      variables: {
        consumerName: 'João',
        businessName: 'Barbearia Top',
        serviceName: 'Barba',
        dateTime: '16/12 às 10:00',
        manageUrl: 'https://koovela.com/a/tok456',
      },
      destinations: {
        sms: '+5511988888888',
      },
    });

    expect(result.dispatched).toBe(false);
    expect(result.reason).toBe('stale_appointment_state');
    expect(sentSms.length).toBe(0);
  });
});

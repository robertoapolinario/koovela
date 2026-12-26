import type { NotificationDispatcher } from '../dispatch/dispatch.ts';
import type { ChannelDestinations } from '../policy/select.ts';
import { computeReminderDueDates, type ReminderSettings } from '../reminders/schedule.ts';
import type { ReminderPoller } from '../reminders/poller.ts';

export interface AppointmentStateChangedEvent {
  eventId: string;
  tenantId: string;
  appointmentId: string;
  consumerId: string;
  newState: 'confirmed' | 'cancelled' | 'rescheduled' | 'professional_changed';
  appointmentAt: Date;
  businessName: string;
  serviceName: string;
  consumerName: string;
  manageUrl: string;
  destinations: ChannelDestinations;
  hasApp?: boolean;
  reminderSettings?: ReminderSettings;
}

export async function onAppointmentStateChanged(
  event: AppointmentStateChangedEvent,
  dispatcher: NotificationDispatcher,
  poller: ReminderPoller,
  now: Date = new Date(),
): Promise<void> {
  const typeMap: Record<AppointmentStateChangedEvent['newState'], string> = {
    confirmed: 'appointment_confirmed',
    cancelled: 'appointment_cancelled',
    rescheduled: 'appointment_rescheduled',
    professional_changed: 'appointment_professional_changed',
  };

  await dispatcher.dispatch({
    eventId: event.eventId,
    tenantId: event.tenantId,
    recipientId: event.consumerId,
    typeCode: typeMap[event.newState],
    appointmentId: event.appointmentId,
    expectedState: event.newState,
    variables: {
      consumerName: event.consumerName,
      businessName: event.businessName,
      serviceName: event.serviceName,
      dateTime: event.appointmentAt.toISOString(),
      manageUrl: event.manageUrl,
    },
    destinations: event.destinations,
    ...(event.hasApp !== undefined ? { hasApp: event.hasApp } : {}),
  });

  if (event.newState === 'cancelled') {
    poller.cancelForAppointment(event.appointmentId);
  } else if (event.newState === 'confirmed' || event.newState === 'rescheduled') {
    poller.cancelForAppointment(event.appointmentId);
    const dueDates = computeReminderDueDates(event.appointmentAt, now, event.reminderSettings);
    poller.schedule(
      dueDates.map((d) => ({
        id: `rem-${event.appointmentId}-${d.index}`,
        appointmentId: event.appointmentId,
        consumerId: event.consumerId,
        index: d.index,
        dueAt: d.dueAt,
        state: 'pending',
      })),
    );
  }
}

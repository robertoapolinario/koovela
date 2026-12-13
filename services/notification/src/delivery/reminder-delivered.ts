export interface ReminderDeliveredEvent {
  eventType: 'notification.reminder.delivered.v1';
  tenantId: string;
  appointmentId: string;
  reminderIndex: 1 | 2 | 3;
  channel: string;
  deliveredAt: string;
}

export function buildReminderDeliveredEvent(
  tenantId: string,
  appointmentId: string,
  reminderIndex: 1 | 2 | 3,
  channel: string,
  now: Date = new Date(),
): ReminderDeliveredEvent {
  return {
    eventType: 'notification.reminder.delivered.v1',
    tenantId,
    appointmentId,
    reminderIndex,
    channel,
    deliveredAt: now.toISOString(),
  };
}

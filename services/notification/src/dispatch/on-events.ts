import type { NotificationDispatcher } from './dispatch.ts';
import type { ChannelDestinations } from '../policy/select.ts';

export interface DomainNotificationEvent {
  eventId: string;
  eventType: string;
  tenantId: string;
  recipientId: string;
  typeCode: string;
  businessName: string;
  extraText: string;
  destinations: ChannelDestinations;
  hasApp?: boolean;
}

export async function onDomainNotificationEvent(
  event: DomainNotificationEvent,
  dispatcher: NotificationDispatcher,
): Promise<void> {
  await dispatcher.dispatch({
    eventId: event.eventId,
    tenantId: event.tenantId,
    recipientId: event.recipientId,
    typeCode: event.typeCode,
    variables: {
      businessName: event.businessName,
      extraText: event.extraText,
    },
    destinations: event.destinations,
    ...(event.hasApp !== undefined ? { hasApp: event.hasApp } : {}),
  });
}

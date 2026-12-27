import type { EmailSender } from '@koovela/platform-email';
import type { SmsProvider } from '@koovela/platform-sms';
import type { PushProvider } from '@koovela/platform-push';
import type { WhatsAppProvider } from '@koovela/platform-whatsapp';
import { selectChannels, type ChannelDestinations } from '../policy/select.ts';
import { renderNotification, type RenderVariables } from '../templates/render.ts';
import { NOTIFICATION_CATALOG, type NotificationChannel } from '../../seeds/catalog.ts';
import { DEFAULT_SETTINGS, inQuietHours, type ReminderSettings } from '../reminders/schedule.ts';

export interface DispatchDeps {
  email: EmailSender;
  sms: SmsProvider;
  push: PushProvider;
  whatsapp: WhatsAppProvider;
  getAppointmentState?: (appointmentId: string) => Promise<string | null>;
  now?: () => Date;
}

export interface DispatchEventInput {
  eventId: string;
  tenantId: string;
  recipientId: string;
  typeCode: string;
  appointmentId?: string;
  expectedState?: string;
  variables: RenderVariables;
  destinations: ChannelDestinations;
  hasApp?: boolean;
  whatsappEnabled?: boolean;
  shortNote?: string;
  isDiscreetService?: boolean;
  isHealthCategory?: boolean;
  /** Silêncio do estabelecimento, para os avisos promocionais (REQ-NOT-013). */
  quietHours?: Pick<ReminderSettings, 'quietStartHour' | 'quietEndHour'>;
  timezone?: string;
}

export interface DispatchResult {
  dispatched: boolean;
  channel?: NotificationChannel;
  reason?: string;
}

export class NotificationDispatcher {
  private readonly seenKeys = new Set<string>();
  public readonly inboxItems: Array<{ recipientId: string; typeCode: string; subject: string; body: string }> = [];
  private readonly deps: DispatchDeps;

  constructor(deps: DispatchDeps) {
    this.deps = deps;
  }

  async dispatch(input: DispatchEventInput): Promise<DispatchResult> {
    if (input.appointmentId && input.expectedState && this.deps.getAppointmentState) {
      const currentState = await this.deps.getAppointmentState(input.appointmentId);
      if (currentState && currentState !== input.expectedState) {
        return { dispatched: false, reason: 'stale_appointment_state' };
      }
    }

    // Tipo fora do catálogo continua essencial, como antes.
    const group = NOTIFICATION_CATALOG.find((e) => e.code === input.typeCode)?.group ?? 'essential';
    if (group === 'promotional' && inQuietHours(this.deps.now?.() ?? new Date(), input.quietHours ?? DEFAULT_SETTINGS, input.timezone ?? 'America/Sao_Paulo')) {
      return { dispatched: false, reason: 'quiet_hours' };
    }

    const selection = selectChannels({
      group,
      hasApp: input.hasApp ?? false,
      isScheduling: Boolean(input.appointmentId),
      destinations: input.destinations,
      whatsappEnabled: input.whatsappEnabled ?? false,
    });

    const channel = selection.primary ?? 'inbox';
    const idempotencyKey = `${input.eventId}:${input.recipientId}:${channel}`;
    if (this.seenKeys.has(idempotencyKey)) {
      return { dispatched: false, reason: 'duplicate_idempotency_key' };
    }
    this.seenKeys.add(idempotencyKey);

    const rendered = renderNotification({
      typeCode: input.typeCode,
      channel,
      locale: 'pt-BR',
      variables: input.variables,
      ...(input.shortNote ? { shortNote: input.shortNote } : {}),
      ...(input.isDiscreetService ? { isDiscreetService: true } : {}),
      ...(input.isHealthCategory ? { isHealthCategory: true } : {}),
    });

    // Always record in inbox
    this.inboxItems.push({
      recipientId: input.recipientId,
      typeCode: input.typeCode,
      subject: rendered.subject,
      body: rendered.text,
    });

    if (channel === 'push' && input.destinations.pushTokens?.[0]) {
      await this.deps.push.send({
        token: input.destinations.pushTokens[0],
        title: rendered.subject,
        body: rendered.text,
      });
    } else if (channel === 'sms' && input.destinations.sms) {
      await this.deps.sms.send({
        to: input.destinations.sms,
        body: rendered.text,
        ref: idempotencyKey,
      });
    } else if (channel === 'email' && input.destinations.email) {
      await this.deps.email.send({
        to: input.destinations.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        ref: idempotencyKey,
      });
    } else if (channel === 'whatsapp' && input.destinations.whatsapp) {
      await this.deps.whatsapp.sendTemplate({
        to: input.destinations.whatsapp,
        templateName: input.typeCode,
        languageCode: 'pt_BR',
        bodyParams: [rendered.text],
        category: 'utility',
      });
    }

    return { dispatched: true, channel };
  }
}

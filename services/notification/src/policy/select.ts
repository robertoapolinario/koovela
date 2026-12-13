import type { NotificationChannel, NotificationGroup } from '../../seeds/catalog.js';

export const DEFAULT_CHANNEL_ORDER: NotificationChannel[] = ['push', 'sms', 'email', 'whatsapp'];
export const TRANSACTIONAL_EMAIL_FROM = 'notificacoes@mail.koovela.com';

export interface ChannelDestinations {
  pushTokens?: string[];
  sms?: string;
  email?: string;
  emailVerified?: boolean;
  whatsapp?: string;
}

export interface SelectChannelsInput {
  group: NotificationGroup;
  hasApp: boolean;
  isScheduling?: boolean;
  destinations: ChannelDestinations;
  whatsappEnabled: boolean;
  preferredChannels?: NotificationChannel[];
  policyOrder?: NotificationChannel[];
}

export interface ChannelSelectionResult {
  primary: NotificationChannel | null;
  fallback: NotificationChannel | null;
  inbox: true;
  allowedChannels: NotificationChannel[];
}

export function selectChannels(input: SelectChannelsInput): ChannelSelectionResult {
  const order = input.policyOrder ?? DEFAULT_CHANNEL_ORDER;
  const available: NotificationChannel[] = [];

  for (const ch of order) {
    if (ch === 'whatsapp' && (input.group === 'promotional' || input.group === 'marketing' || !input.whatsappEnabled)) {
      continue;
    }
    if (input.preferredChannels && !input.preferredChannels.includes(ch) && input.group !== 'essential') {
      continue;
    }
    if (ch === 'push' && input.hasApp && (input.destinations.pushTokens?.length ?? 0) > 0) {
      available.push('push');
    } else if (ch === 'sms' && input.destinations.sms) {
      available.push('sms');
    } else if (ch === 'email' && input.destinations.email && input.destinations.emailVerified !== false) {
      available.push('email');
    } else if (ch === 'whatsapp' && input.destinations.whatsapp) {
      available.push('whatsapp');
    }
  }

  return {
    primary: available[0] ?? null,
    fallback: available[1] ?? null,
    inbox: true,
    allowedChannels: available,
  };
}

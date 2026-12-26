import type { NotificationChannel, NotificationGroup } from '../../seeds/catalog.ts';
import type { MaybePromise } from '../maybe-promise.ts';

/** `browser` é o Web Push, opcional (REQ-NOT-001). */
export type PreferenceChannel = NotificationChannel | 'browser';

/** Grupos que o consumidor ajusta (REQ-NOT-040): essenciais, lembretes e pós-atendimento. */
export const CONSUMER_GROUPS = ['essential', 'reminders', 'post_service'] as const satisfies readonly NotificationGroup[];

const DEFAULT_CHANNELS: readonly NotificationChannel[] = ['push', 'sms', 'email', 'inbox'];
/** Só com opt-in por canal (REQ-NOT-042; CONST IV): sem escolha, nada além da central. */
const OPT_IN_GROUPS: readonly NotificationGroup[] = ['marketing', 'promotional'];

export const defaultChannels = (group: NotificationGroup): PreferenceChannel[] =>
  OPT_IN_GROUPS.includes(group) ? ['inbox'] : [...DEFAULT_CHANNELS];

/** A central de avisos é o canal mínimo de todo grupo (REQ-NOT-040). */
export const withInbox = <C extends PreferenceChannel>(channels: readonly C[]): (C | 'inbox')[] => [
  ...new Set<C | 'inbox'>([...channels, 'inbox']),
];

export type SetPreferenceResult = { ok: true } | { ok: false; error: string };

export interface PreferencesPort {
  set(consumerId: string, group: NotificationGroup, channels: NotificationChannel[]): MaybePromise<SetPreferenceResult>;
  get(consumerId: string, group: NotificationGroup): MaybePromise<PreferenceChannel[]>;
}

/** Preferências em memória: só para teste de unidade. O domínio usa `DbPreferencesStore`. */
export class PreferencesStore implements PreferencesPort {
  private readonly prefs = new Map<string, NotificationChannel[]>();

  set(consumerId: string, group: NotificationGroup, channels: NotificationChannel[]): SetPreferenceResult {
    if (group === 'essential' && channels.length === 0) {
      return { ok: false, error: 'essential_requires_at_least_inbox' };
    }
    this.prefs.set(`${consumerId}:${group}`, withInbox(channels));
    return { ok: true };
  }

  get(consumerId: string, group: NotificationGroup): NotificationChannel[] {
    return this.prefs.get(`${consumerId}:${group}`) ?? [...DEFAULT_CHANNELS];
  }
}

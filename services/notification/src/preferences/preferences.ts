import type { NotificationChannel, NotificationGroup } from '../../seeds/catalog.ts';

export class PreferencesStore {
  private readonly prefs = new Map<string, NotificationChannel[]>();

  set(consumerId: string, group: NotificationGroup, channels: NotificationChannel[]): { ok: true } | { ok: false; error: string } {
    if (group === 'essential' && channels.length === 0) {
      return { ok: false, error: 'essential_requires_at_least_inbox' };
    }
    const normalized: NotificationChannel[] = channels.includes('inbox') ? channels : [...channels, 'inbox'];
    this.prefs.set(`${consumerId}:${group}`, normalized);
    return { ok: true };
  }

  get(consumerId: string, group: NotificationGroup): NotificationChannel[] {
    return this.prefs.get(`${consumerId}:${group}`) ?? ['push', 'sms', 'email', 'inbox'];
  }
}

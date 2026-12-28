import type { Kysely } from 'kysely';
import { fromJson, type NotificationTenantDb } from './db.ts';
import { DEFAULT_SETTINGS, type ReminderSettings } from './reminders/schedule.ts';

export interface TenantNotificationSettings {
  readonly reminders: ReminderSettings;
  readonly shortNote: string | null;
  readonly discreetServiceIds: readonly string[];
  readonly ownerDailyDigest: boolean;
}

const hourOf = (time: string): number => Number(time.slice(0, 2));

/** Configuração de avisos do tenant; sem linha gravada, valem os padrões (REQ-NOT-010/013/052). */
export async function loadSettings(db: Kysely<NotificationTenantDb>): Promise<TenantNotificationSettings> {
  const row = await db.selectFrom('notification_settings').selectAll().limit(1).executeTakeFirst();
  if (!row) return { reminders: DEFAULT_SETTINGS, shortNote: null, discreetServiceIds: [], ownerDailyDigest: false };
  return {
    reminders: { remindersMinutes: fromJson<number[]>(row.reminders), quietStartHour: hourOf(row.quiet_start), quietEndHour: hourOf(row.quiet_end) },
    shortNote: row.short_note,
    discreetServiceIds: fromJson<string[]>(row.discreet_service_ids),
    ownerDailyDigest: Boolean(Number(row.owner_daily_digest)),
  };
}

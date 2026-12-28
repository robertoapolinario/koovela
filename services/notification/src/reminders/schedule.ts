export interface ScheduledReminder {
  id: string;
  appointmentId: string;
  consumerId: string;
  index: 1 | 2 | 3;
  dueAt: Date;
  state: 'pending' | 'sent' | 'cancelled';
}

export interface ReminderSettings {
  /** Offsets in minutes before appointment (30 to 4320 = 72h), max 3 */
  remindersMinutes: number[];
  quietStartHour: number; // e.g. 21
  quietEndHour: number;   // e.g. 8
}

export const DEFAULT_SETTINGS: ReminderSettings = {
  remindersMinutes: [1440, 120],
  quietStartHour: 21,
  quietEndHour: 8,
};

export function computeReminderDueDates(
  appointmentAt: Date,
  now: Date,
  settings: ReminderSettings = DEFAULT_SETTINGS,
  timezone = 'UTC',
): Array<{ index: 1 | 2 | 3; dueAt: Date }> {
  const leadMs = appointmentAt.getTime() - now.getTime();
  // Edge case: appointment made < 2h in advance only gets confirmation, no reminders
  if (leadMs < 2 * 60 * 60 * 1000) {
    return [];
  }

  const offsets = settings.remindersMinutes
    .filter((m) => m >= 30 && m <= 72 * 60)
    .slice(0, 3);

  const result: Array<{ index: 1 | 2 | 3; dueAt: Date }> = [];
  offsets.forEach((minutes, idx) => {
    const rawDue = new Date(appointmentAt.getTime() - minutes * 60 * 1000);
    if (rawDue.getTime() <= now.getTime()) {
      return;
    }
    const adjusted =
      minutes <= 180
        ? rawDue // <= 3h before ignores quiet hours (REQ-NOT-013)
        : adjustForQuietHours(rawDue, settings.quietStartHour, settings.quietEndHour, timezone);

    if (adjusted.getTime() > now.getTime()) {
      result.push({ index: (idx + 1) as 1 | 2 | 3, dueAt: adjusted });
    }
  });

  return result;
}

/** Hora e minuto locais (REQ-NOT-013: o silêncio é no fuso da filial). */
function localTime(date: Date, timezone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(date);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { hour: part('hour'), minute: part('minute') };
}

/** Está no horário de silêncio, no fuso da filial (REQ-NOT-013)? */
export function inQuietHours(at: Date, settings: Pick<ReminderSettings, 'quietStartHour' | 'quietEndHour'>, timezone: string): boolean {
  const { hour } = localTime(at, timezone);
  const { quietStartHour: start, quietEndHour: end } = settings;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

/** Lembrete que cairia no silêncio é antecipado para um minuto antes de ele começar. */
function adjustForQuietHours(date: Date, quietStart: number, quietEnd: number, timezone: string): Date {
  const { hour, minute } = localTime(date, timezone);
  if (!inQuietHours(date, { quietStartHour: quietStart, quietEndHour: quietEnd }, timezone)) return date;
  const minutesInQuiet = ((hour - quietStart + 24) % 24) * 60 + minute;
  const minuteStart = Math.floor(date.getTime() / 60_000) * 60_000;
  return new Date(minuteStart - (minutesInQuiet + 1) * 60_000);
}

import type { ScheduledReminder } from './schedule.js';

export class ReminderPoller {
  private readonly reminders: ScheduledReminder[] = [];

  schedule(items: ScheduledReminder[]): void {
    this.reminders.push(...items);
  }

  cancelForAppointment(appointmentId: string): void {
    for (const r of this.reminders) {
      if (r.appointmentId === appointmentId && r.state === 'pending') {
        r.state = 'cancelled';
      }
    }
  }

  async pollDue(now: Date, onDue: (reminder: ScheduledReminder) => Promise<void>): Promise<number> {
    let processed = 0;
    for (const r of this.reminders) {
      if (r.state === 'pending' && r.dueAt.getTime() <= now.getTime()) {
        r.state = 'sent';
        await onDue(r);
        processed += 1;
      }
    }
    return processed;
  }

  listPending(appointmentId: string): ScheduledReminder[] {
    return this.reminders.filter((r) => r.appointmentId === appointmentId && r.state === 'pending');
  }
}

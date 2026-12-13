import { describe, expect, it } from 'vitest';
import { computeReminderDueDates } from './schedule.js';
import { ReminderPoller } from './poller.js';

describe('Reminders scheduling and quiet hours (T016)', () => {
  it('creates up to 3 reminders and cancels on cancellation (REQ-NOT-014, SC-003)', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    const appt = new Date('2026-12-17T15:00:00Z');
    const dueDates = computeReminderDueDates(appt, now, {
      remindersMinutes: [1440, 180, 60],
      quietStartHour: 21,
      quietEndHour: 8,
    });
    expect(dueDates.length).toBe(3);

    const poller = new ReminderPoller();
    poller.schedule(
      dueDates.map((d) => ({
        id: `r-${d.index}`,
        appointmentId: 'appt-1',
        consumerId: 'c-1',
        index: d.index,
        dueAt: d.dueAt,
        state: 'pending',
      })),
    );
    expect(poller.listPending('appt-1').length).toBe(3);
    poller.cancelForAppointment('appt-1');
    expect(poller.listPending('appt-1').length).toBe(0);
  });

  it('anticipates non-urgent reminders during quiet hours 21:00-08:00, while <= 3h ignores quiet hours (REQ-NOT-013)', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    // Appointment at 04:00 UTC -> 24h before is 04:00 UTC (in quiet hours), 2h before is 02:00 UTC (ignores quiet hours)
    const appt = new Date('2026-12-17T04:00:00Z');
    const dueDates = computeReminderDueDates(appt, now, {
      remindersMinutes: [1440, 120],
      quietStartHour: 21,
      quietEndHour: 8,
    });
    expect(dueDates.length).toBe(2);
    expect(dueDates[0]!.dueAt.getUTCHours()).toBe(20); // anticipated to 20:59
    expect(dueDates[1]!.dueAt.getUTCHours()).toBe(2);  // <= 3h ignores quiet hours
  });

  it('creates no reminders when appointment is made < 2h in advance', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    const appt = new Date('2026-12-15T11:30:00Z');
    const dueDates = computeReminderDueDates(appt, now);
    expect(dueDates.length).toBe(0);
  });
});

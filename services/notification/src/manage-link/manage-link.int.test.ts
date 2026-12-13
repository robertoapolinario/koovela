import { describe, expect, it } from 'vitest';
import { ManageLinkStore, hashManageToken } from './manage-link.js';
import { ManageLinkActions } from './actions.js';

describe('ManageLinkStore and ManageLinkActions (T026)', () => {
  it('stores 128-bit token only as hash, expires 24h after appointment, and is revocable', () => {
    const store = new ManageLinkStore();
    const apptAt = new Date('2026-12-20T14:00:00Z');
    const { token, record } = store.issue('appt-1', 'c-1', apptAt);

    expect(token).toHaveLength(32); // 128 bits hex
    expect(record.tokenHash).toBe(hashManageToken(token));
    expect(record.tokenHash).not.toBe(token);
    expect(record.expiresAt.getTime()).toBe(apptAt.getTime() + 24 * 60 * 60 * 1000);

    // Valid before expiry
    expect(store.validate(token, new Date('2026-12-20T15:00:00Z'))).not.toBeNull();
    // Expired after 24h
    expect(store.validate(token, new Date('2026-12-21T14:00:01Z'))).toBeNull();

    // Revocable
    expect(store.revoke(token)).toBe(true);
    expect(store.validate(token, new Date('2026-12-20T15:00:00Z'))).toBeNull();
  });

  it('confirms attendance without OTP, but requires OTP for reschedule/cancel (REQ-NOT-020/021/023)', () => {
    const store = new ManageLinkStore();
    const actions = new ManageLinkActions(store);
    const apptAt = new Date('2026-12-20T14:00:00Z');
    const { token } = store.issue('appt-2', 'c-2', apptAt);
    const now = new Date('2026-12-20T10:00:00Z');

    const confirmed = actions.confirmAttendance(token, 'manage_link', now);
    expect(confirmed?.appointmentId).toBe('appt-2');

    const noOtp = actions.manageWithOtp(token, 'cancel', false, now);
    expect(noOtp).toEqual({ ok: false, status: 401 });

    const withOtp = actions.manageWithOtp(token, 'cancel', true, now);
    expect(withOtp).toEqual({ ok: true, action: 'cancel', appointmentId: 'appt-2' });
  });
});

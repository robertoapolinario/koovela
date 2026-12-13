import type { ManageLinkStore } from './manage-link.js';

export interface AttendanceConfirmation {
  appointmentId: string;
  consumerId: string;
  channel: string;
  confirmedAt: Date;
}

export class ManageLinkActions {
  public readonly confirmations = new Map<string, AttendanceConfirmation>();
  private readonly store: ManageLinkStore;

  constructor(store: ManageLinkStore) {
    this.store = store;
  }

  confirmAttendance(token: string, channel: string, now: Date = new Date()): AttendanceConfirmation | null {
    const link = this.store.validate(token, now);
    if (!link) return null;
    const confirmation: AttendanceConfirmation = {
      appointmentId: link.appointmentId,
      consumerId: link.consumerId,
      channel,
      confirmedAt: now,
    };
    this.confirmations.set(link.appointmentId, confirmation);
    return confirmation;
  }

  manageWithOtp(
    token: string,
    action: 'reschedule' | 'cancel',
    otpVerified: boolean,
    now: Date = new Date(),
  ): { ok: true; action: string; appointmentId: string } | { ok: false; status: 401 | 404 } {
    const link = this.store.validate(token, now);
    if (!link) return { ok: false, status: 404 };
    if (!otpVerified) return { ok: false, status: 401 };
    return { ok: true, action, appointmentId: link.appointmentId };
  }
}

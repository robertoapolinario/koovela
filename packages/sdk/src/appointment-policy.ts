export interface PolicyView {
  readonly state: string;
  readonly start_at: string;
  readonly establishment_unavailable?: boolean | undefined;
  readonly policy_consequences?: { readonly can_cancel: boolean; readonly can_reschedule: boolean } | undefined;
}

/** Chave do texto que explica por que remarcar ou cancelar sumiu (spec 010 US3, cenários 3 e 6); `null` sem restrição. */
export function policyNoticeKey(appt: PolicyView, now = Date.now()): 'appointments.policy_no_cancel' | 'appointments.policy_no_reschedule' | null {
  if (appt.state !== 'CONFIRMADO' || appt.establishment_unavailable || !appt.policy_consequences) return null;
  if (new Date(appt.start_at).getTime() <= now) return null;
  if (!appt.policy_consequences.can_cancel) return 'appointments.policy_no_cancel';
  return appt.policy_consequences.can_reschedule ? null : 'appointments.policy_no_reschedule';
}

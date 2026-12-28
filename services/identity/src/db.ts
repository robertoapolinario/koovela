import type { Generated } from 'kysely';

/** Tabelas do `identity` em `koovela_identity` (migrations/0001_identity_core.ts; data-model.md). */
export type ConsumerState = 'pre_registered' | 'active' | 'deactivated' | 'erasure_pending';
export type OtpPurpose = 'login' | 'phone_change_old' | 'phone_change_new' | 'account_deletion' | 'care_consent' | 'appointment_manage';
export type OtpState = 'issued' | 'verified' | 'expired' | 'exhausted';
export type StaffState = 'invited' | 'active' | 'temporarily_locked' | 'deactivated';
export type StaffKind = 'tenant_staff' | 'platform_admin';
export type TenantRole = 'owner' | 'manager' | 'receptionist' | 'professional';
export type AdminProfile = 'support' | 'finance_ops' | 'growth' | 'sre';
export type SubjectKind = 'consumer' | 'staff' | 'platform_admin' | 'support';
export type Surface = 'consumer_app' | 'consumer_web' | 'tenant_web' | 'pro_app' | 'admin_web';

/** Valor cifrado por campo (`kv<n>.…`, packages/platform/crypto). */
export type Sealed = string;

export interface IdentityDb {
  identity_crypto_key: { version: number; wrapped_dek: string; created_at: Generated<Date> };
  identity_consumer: {
    consumer_id: Buffer;
    name: Sealed;
    phone: Sealed;
    phone_hmac: Buffer;
    email: Sealed | null;
    email_hmac: Buffer | null;
    email_verified_at: Date | null;
    cpf: Sealed | null;
    cpf_hmac: Buffer | null;
    birth_date: Sealed | null;
    profile_stage: Generated<number>;
    state: ConsumerState;
    last_seen_at: Date | null;
    app_first_seen_at: Generated<Date | null>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  identity_otp_challenge: {
    challenge_id: Buffer;
    phone_hmac: Buffer;
    phone: Sealed;
    purpose: OtpPurpose;
    code_hmac: Buffer;
    attempts: Generated<number>;
    expires_at: Date;
    state: OtpState;
    delivery_failures: Generated<number>;
    pending_name: Sealed | null;
    ip_trunc: string;
    created_at: Generated<Date>;
  };
  identity_suspended_tenant: { tenant_id: Buffer; since: Date };
  identity_mfa_challenge: {
    challenge_id: Buffer;
    account_id: Buffer | null;
    purpose: 'login' | 'enroll' | 'step_up';
    surface: Surface;
    session_id: Buffer | null;
    webauthn_challenge: string | null;
    pending_totp_secret: Sealed | null;
    attempts: Generated<number>;
    expires_at: Date;
    used_at: Date | null;
    created_at: Generated<Date>;
  };
  identity_email_verification: { token_hash: Buffer; subject_kind: 'consumer' | 'staff'; subject_id: Buffer; email_hmac: Buffer; expires_at: Date; used_at: Date | null; created_at: Generated<Date> };
  identity_erasure_request: { request_id: Buffer; consumer_id: Buffer; requested_at: Date; state: 'registered' | 'in_progress' | 'done'; channel: 'app' | 'web' };
  identity_person: { person_id: Buffer; display_name: Sealed; created_at: Generated<Date> };
  identity_staff_account: {
    account_id: Buffer;
    person_id: Buffer;
    email: Sealed;
    email_hmac: Buffer;
    email_verified_at: Date | null;
    password_hash: string | null;
    mfa_totp_secret: Sealed | null;
    mfa_enrolled_at: Date | null;
    /** Último passo TOTP aceito (contra reutilização do mesmo código). */
    mfa_totp_last_step: number | null;
    failed_logins: Generated<number>;
    locked_until: Date | null;
    state: StaffState;
    kind: StaffKind;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  identity_webauthn_credential: {
    credential_id: Buffer;
    account_id: Buffer;
    public_key: Buffer;
    sign_count: Generated<number>;
    transports: string | null;
    name: string;
    created_at: Generated<Date>;
    last_used_at: Date | null;
  };
  identity_recovery_code: { code_id: Buffer; account_id: Buffer; code_hash: string; used_at: Date | null };
  identity_tenant_membership: {
    membership_id: Buffer;
    tenant_id: Buffer;
    person_id: Buffer;
    role: TenantRole;
    branch_scope: string | null;
    grants: string | null;
    state: 'active' | 'removed';
    version: Generated<number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  identity_invitation: {
    invitation_id: Buffer;
    tenant_id: Buffer;
    email: Sealed;
    email_hmac: Buffer;
    role: TenantRole;
    branch_scope: string | null;
    invited_by: Buffer;
    token_hash: Buffer;
    expires_at: Date;
    state: 'pending' | 'accepted' | 'expired' | 'revoked';
    accepted_by_person_id: Buffer | null;
    accepted_at: Date | null;
    created_at: Generated<Date>;
  };
  identity_staff_signup: {
    signup_id: Buffer;
    email: Sealed;
    email_hmac: Buffer;
    display_name: Sealed;
    password_hash: string;
    token_hash: Buffer;
    expires_at: Date;
    state: 'pending' | 'confirmed' | 'expired';
    created_at: Generated<Date>;
    confirmed_at: Date | null;
  };
  identity_platform_admin_profile: {
    account_id: Buffer;
    profile: AdminProfile;
    support_level: 'n1' | 'n2' | null;
    created_by: Buffer;
    state: 'active' | 'deactivated';
    created_at: Generated<Date>;
  };
  identity_session: {
    session_id: Buffer;
    subject_kind: SubjectKind;
    subject_id: Buffer;
    active_tenant_id: Buffer | null;
    surface: Surface;
    device_name: string | null;
    country: string | null;
    auth_time: Date;
    mfa_at: Date | null;
    created_at: Generated<Date>;
    last_used_at: Date;
    idle_expires_at: Date;
    revoked_at: Date | null;
    revoked_reason: string | null;
  };
  identity_refresh_token: { token_hash: Buffer; session_id: Buffer; family_id: Buffer; issued_at: Date; rotated_at: Date | null; replaced_by: Buffer | null };
  identity_support_session: {
    support_session_id: Buffer;
    agent_account_id: Buffer;
    tenant_id: Buffer;
    justification: string;
    ticket_ref: string | null;
    started_at: Date;
    expires_at: Date;
    ended_at: Date | null;
    end_reason: 'expired' | 'agent' | 'tenant' | 'tenant_suspended' | null;
    read_only: Generated<boolean | number>;
  };
  identity_privileged_action_log: {
    action_id: Buffer;
    actor_account_id: Buffer;
    actor_profile: string;
    support_session_id: Buffer | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    tenant_id: Buffer | null;
    justification: string | null;
    ip: string;
    request_id: string;
    occurred_at: Date;
    result: 'allowed' | 'denied';
  };
  identity_outbox: {
    event_id: string;
    event_type: string;
    exchange: string;
    payload: string;
    headers: string;
    created_at: Generated<Date>;
    published_at: Date | null;
    attempts: Generated<number>;
  };
}

/** Colunas 🔒 (data-model.md): o guarda de PII recusa valor em claro nelas (T008). */
export const PII_COLUMNS = {
  identity_consumer: ['name', 'phone', 'email', 'cpf', 'birth_date'],
  identity_otp_challenge: ['phone', 'pending_name'],
  identity_person: ['display_name'],
  identity_staff_account: ['email', 'mfa_totp_secret'],
  identity_mfa_challenge: ['pending_totp_secret'],
  identity_invitation: ['email'],
  identity_staff_signup: ['email', 'display_name'],
} as const;

/** Coluna JSON de lista (o driver pode devolver texto ou já o array). */
export function jsonList(v: unknown): string[] | null {
  if (v === null || v === undefined) return null;
  const parsed = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : null;
}

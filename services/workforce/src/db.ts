import type { Generated } from 'kysely';

export type EngagementKind = 'clt' | 'pj' | 'commissioned' | 'station_lessee';
export type ProfessionalState = 'active' | 'ended';
export type RecipientState = 'pending' | 'active' | 'split_risk';
export type TimeOffKind = 'vacation' | 'day_off' | 'absence' | 'block' | 'other';
export type TimeOffState = 'requested' | 'approved' | 'rejected' | 'expired' | 'direct' | 'canceled';
export type SwapState = 'proposed' | 'peer_accepted' | 'approved' | 'rejected' | 'canceled';
export type CommissionBase = 'full' | 'discounted';
export type CommissionLevel = 'business' | 'professional' | 'service' | 'professional_service';
export type CommissionEntryKind = 'earning' | 'adjustment' | 'reversal';
export type CommissionEntryStatus = 'estimated' | 'confirmed' | 'reversed';
export type PortfolioPhotoState = 'pending' | 'approved' | 'rejected';

/** Conexão global usada apenas para descoberta de schemas (`information_schema.SCHEMATA`). */
export interface WorkforceGlobalDb {
  workforce_outbox: {
    event_id: Buffer;
    exchange: string;
    routing_key: string;
    payload: unknown;
    tenant_id: Buffer | null;
    created_at: Generated<Date>;
    published_at: Date | null;
  };
}

/** Tabelas do `workforce` no schema do tenant (`t_<hex32>`, 0001_workforce.ts). */
export interface WorkforceTenantDb {
  workforce_business_ref: {
    business_id: Buffer;
    slug: string;
    vertical_code: string;
    cluster: string;
    health_restrictions: Generated<boolean | number>;
    price_display: 'public' | 'never';
    state: 'draft' | 'published' | 'unpublished';
    updated_at: Generated<Date>;
  };
  workforce_branch_ref: {
    branch_id: Buffer;
    business_id: Buffer;
    name: string;
    slug: string | null;
    timezone: string;
    state: 'draft' | 'active' | 'paused' | 'closed';
    updated_at: Generated<Date>;
  };
  workforce_branch_hours_view: {
    branch_id: Buffer;
    business_id: Buffer;
    timezone: string;
    weekly_json: unknown;
    exceptions_json: unknown;
    version: number;
    updated_at: Generated<Date>;
  };
  workforce_professional: {
    professional_id: Buffer;
    business_id: Buffer;
    person_id: Buffer | null;
    /** Convite enviado no cadastro; quem o aceita vira o `person_id`. */
    invitation_id: Generated<Buffer | null>;
    display_name: string;
    bio: string | null;
    specialties: unknown;
    photo_media_id: Buffer | null;
    photo_url: string | null;
    image_consent_at: Date | null;
    council: string | null;
    registration_number: string | null;
    registration_uf: string | null;
    state: ProfessionalState;
    recipient_state: RecipientState;
    used: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_engagement: {
    engagement_id: Buffer;
    professional_id: Buffer;
    business_id: Buffer;
    kind: EngagementKind;
    start_date: string | Date;
    end_date: string | Date | null;
    state: ProfessionalState;
    /** Preenchida num vínculo `active`: fim agendado para `end_date` (REQ-EQP-062). */
    end_requested_by: Generated<Buffer | null>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_engagement_history: {
    history_id: Buffer;
    engagement_id: Buffer;
    professional_id: Buffer;
    kind: EngagementKind;
    effective_from: string | Date;
    effective_to: string | Date | null;
    changed_by: Buffer;
    created_at: Generated<Date>;
  };
  workforce_professional_branch: {
    professional_id: Buffer;
    branch_id: Buffer;
  };
  workforce_professional_service: {
    professional_id: Buffer;
    item_kind: 'service' | 'combo';
    item_id: Buffer;
    duration_min: number | null;
    price_cents: bigint | string | null;
    currency: string | null;
    valid_from: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_schedule: {
    schedule_id: Buffer;
    professional_id: Buffer;
    branch_id: Buffer;
    valid_from: string | Date;
    valid_to: string | Date | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_schedule_interval: {
    interval_id: Buffer;
    schedule_id: Buffer;
    weekday: number;
    start_local: string;
    end_local: string;
  };
  workforce_time_off: {
    time_off_id: Buffer;
    professional_id: Buffer;
    starts_at: Date;
    ends_at: Date;
    all_day: Generated<boolean | number>;
    kind: TimeOffKind;
    reason: string | null;
    decision_reason: string | null;
    state: TimeOffState;
    requested_by: Buffer;
    decided_by: Buffer | null;
    decided_at: Date | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_shift_swap: {
    swap_id: Buffer;
    branch_id: Buffer;
    proposer_id: Buffer;
    peer_id: Buffer;
    date_a: string | Date;
    date_b: string | Date;
    state: SwapState;
    decision_reason: string | null;
    decided_by: Buffer | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  workforce_commission_settings: {
    settings_id: Buffer;
    version_id: Buffer;
    business_id: Buffer;
    base: CommissionBase;
    deduct_payment_fees: Generated<boolean | number>;
    valid_from: Date;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  workforce_commission_rule: {
    rule_id: Buffer;
    version_id: Buffer;
    business_id: Buffer;
    level: CommissionLevel;
    professional_id: Buffer | null;
    service_id: Buffer | null;
    rate_bps: number;
    owner_share_bps: number | null;
    floor_cents: bigint | string | null;
    cap_cents: bigint | string | null;
    valid_from: Date;
    valid_to: Date | null;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  workforce_commission_entry: {
    entry_id: Buffer;
    professional_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    appointment_id: Buffer | null;
    service_id: Buffer | null;
    kind: CommissionEntryKind;
    status: CommissionEntryStatus;
    base_cents: bigint | string | null;
    amount_cents: bigint | string;
    currency: string;
    rate_bps: number;
    rule_version_id: Buffer | null;
    settings_version_id: Buffer | null;
    reason: string | null;
    occurred_at: Date;
    created_at: Generated<Date>;
  };
  workforce_portfolio_photo: {
    photo_id: Buffer;
    professional_id: Buffer;
    media_id: Buffer;
    url: string;
    caption: string | null;
    consent_text_version: string;
    consented_at: Date;
    state: PortfolioPhotoState;
    decided_by: Buffer | null;
    decided_at: Date | null;
    created_at: Generated<Date>;
  };
  workforce_portfolio_settings: {
    business_id: Buffer;
    require_approval: boolean | number;
    updated_by: Buffer | null;
    updated_at: Generated<Date>;
  };
  workforce_inbox: {
    consumer: string;
    event_id: string;
    processed_at: Generated<Date>;
  };
  workforce_outbox: {
    event_id: Buffer;
    exchange: string;
    routing_key: string;
    payload: unknown;
    tenant_id: Buffer | null;
    created_at: Generated<Date>;
    published_at: Date | null;
  };
}

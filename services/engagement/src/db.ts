import type { Generated } from 'kysely';

/** Tabelas globais do domínio, em `koovela_platform` (migrações 0002, 0004 e 0007). */
export interface EngagementGlobalDb {
  engagement_appointment_tenant: {
    appointment_id: Buffer;
    tenant_id: Buffer;
  };
  engagement_rating_summary: {
    scope: RatingScope;
    scope_id: Buffer;
    tenant_id: Buffer;
    average_x10: number | null;
    count_12m: number;
    updated_at: Date;
  };
  engagement_moderation_terms: {
    version: number;
    /** `json`: chega já convertido do mysql2 e é gravado como texto. */
    offensive: unknown;
    health: unknown;
    spike_min: number;
    created_by: Buffer | null;
    created_at: Generated<Date>;
  };
  engagement_moderation_queue: {
    review_id: Buffer;
    tenant_id: Buffer;
    kind: ModerationKind;
    due_at: Date;
  };
  engagement_care_consent_text: {
    version: string;
    title: string;
    body: string;
    broadens_use: Generated<number | boolean>;
    published_at: Generated<Date>;
  };
  engagement_care_consumer_tenant: {
    consumer_id: Buffer;
    tenant_id: Buffer;
    updated_at: Generated<Date>;
  };
  engagement_care_business_tenant: {
    business_id: Buffer;
    tenant_id: Buffer;
  };
}

export type CareConsentState = 'requested' | 'granted' | 'refused' | 'no_answer' | 'revoked';
export type CareConsentChannel = 'app' | 'web' | 'notice_link' | 'counter_otp';
export type CareNoteState = 'draft' | 'saved' | 'closed';
export type CareAlertState = 'active' | 'deactivated';

export type ModerationDecision = 'publish' | 'keep' | 'remove';

export type RatingScope = 'business' | 'branch' | 'professional';

export type ReviewState = 'held' | 'scheduled' | 'published' | 'private' | 'removed';
/** Quem respondeu pelo estabelecimento. */
export type ReplyRole = 'owner' | 'branch_manager' | 'professional';
export type HoldReason = 'offensive' | 'personal_data' | 'health_terms' | 'volume_spike';
/** Retida pela triagem ou denunciada pelo estabelecimento. */
export type ModerationKind = 'held' | 'reported';
export type ReportReason = 'offensive' | 'personal_data' | 'health_data' | 'unrelated' | 'conflict_of_interest' | 'spam';
/** `closed`: o autor removeu a avaliação antes da decisão. */
export type ReportState = 'open' | 'upheld' | 'rejected' | 'closed';
export type RequestStage = 'request' | 'reminder' | 'done';

/** Tabelas do domínio no schema do tenant (migrações 0001, 0003, 0005, 0006 e 0008). */
export interface EngagementTenantDb {
  engagement_inbox: {
    consumer: string;
    event_id: string;
    processed_at: Generated<Date>;
  };
  engagement_appointment_ref: {
    appointment_id: Buffer;
    consumer_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    item_id: Buffer;
    professional_id: Buffer | null;
    start_at: Date;
    timezone: string;
    state: string;
    completed_at: Date | null;
    last_event_at: Date;
    origin: string | null;
  };
  engagement_series_occurrence: {
    appointment_id: Buffer;
    series_id: Buffer;
  };
  engagement_review_request: {
    appointment_id: Buffer;
    consumer_id: Buffer;
    stage: Generated<RequestStage>;
    next_at: Date;
    created_at: Generated<Date>;
  };
  engagement_rating_projection: {
    scope: RatingScope;
    scope_id: Buffer;
    business_id: Buffer;
    sum_12m: number;
    count_12m: number;
    updated_at: Date;
  };
  engagement_review_settings: {
    business_id: Buffer;
    show_reviews_on_page: Generated<number | boolean>;
    updated_at: Generated<Date>;
  };
  engagement_on_site_payment: {
    payment_id: string;
    appointment_id: Buffer;
    voided: boolean;
  };
  engagement_review_volume: {
    business_id: Buffer;
    day: string;
    submitted: number;
    manual_on_site: number;
  };
  engagement_former_professional: {
    professional_id: Buffer;
    ended_at: Date;
  };
  engagement_review_reply: {
    review_id: Buffer;
    author_id: Buffer;
    author_role: ReplyRole;
    body: string;
    editable_until: Date;
    created_at: Date;
    updated_at: Date;
  };
  engagement_review_report: {
    report_id: Buffer;
    review_id: Buffer;
    reporter_id: Buffer;
    reason: ReportReason;
    note: string | null;
    due_at: Date;
    state: ReportState;
    moderator_id: Generated<Buffer | null>;
    decision_note: Generated<string | null>;
    decided_at: Generated<Date | null>;
    created_at: Date;
  };
  engagement_review_decision: {
    decision_id: Buffer;
    review_id: Buffer;
    report_id: Buffer | null;
    moderator_id: Buffer;
    decision: ModerationDecision;
    /** O que levou a avaliação à fila: motivo da retenção ou da denúncia. */
    basis: HoldReason | ReportReason;
    reason: string;
    rating: number;
    comment: string | null;
    created_at: Date;
  };
  engagement_review: {
    review_id: Buffer;
    appointment_id: Buffer;
    consumer_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    item_id: Buffer;
    professional_id: Buffer | null;
    rating: number;
    /** `json`: chega já convertido do mysql2 e é gravado como texto. */
    tags: unknown;
    comment: string | null;
    show_first_name: number | boolean;
    author_display: string;
    service_month: string;
    state: ReviewState;
    publish_at: Date | null;
    editable_until: Date;
    idempotency_key: string;
    edited_at: Generated<Date | null>;
    removed_at: Generated<Date | null>;
    removed_by: Generated<'consumer' | 'moderation' | null>;
    hold_reason: Generated<HoldReason | null>;
    announced: Generated<number | boolean>;
    created_at: Generated<Date>;
  };
  engagement_care_settings: {
    business_id: Buffer;
    notes_enabled: number | boolean;
    template_set_id: Buffer | null;
    updated_at: Generated<Date>;
  };
  engagement_care_consent: {
    consent_id: Buffer;
    business_id: Buffer;
    holder_consumer_id: Buffer;
    state: CareConsentState;
    text_version: string;
    channel: CareConsentChannel;
    challenge_id: Buffer | null;
    device_fingerprint: string | null;
    ip: string | null;
    requested_at: Date | null;
    expires_at: Date | null;
    decided_at: Date | null;
    granted_at: Date | null;
    revoked_at: Date | null;
    created_at: Generated<Date>;
  };
  engagement_care_consent_link: {
    link_id: Buffer;
    consent_id: Buffer;
    business_id: Buffer;
    holder_consumer_id: Buffer;
    token_hash: string;
    expires_at: Date;
    used_at: Date | null;
    created_at: Generated<Date>;
  };
  engagement_care_note_key: {
    key_ref: Buffer;
    wrapped_dek: string;
    created_at: Generated<Date>;
  };
  engagement_care_alert_key: {
    key_ref: Buffer;
    wrapped_dek: string;
    created_at: Generated<Date>;
  };
  engagement_care_note: {
    note_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    subject_person_id: Buffer;
    holder_consumer_id: Buffer;
    appointment_id: Buffer;
    author_professional_id: Buffer;
    author_account_id: Buffer;
    template_id: string | null;
    body: string;
    state: CareNoteState;
    version_count: number;
    saved_at: Date;
    editable_until: Date;
    key_ref: Buffer;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  engagement_care_note_version: {
    version_id: Buffer;
    note_id: Buffer;
    version_num: number;
    body: string;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  engagement_care_note_addendum: {
    addendum_id: Buffer;
    note_id: Buffer;
    author_id: Buffer;
    body: string;
    created_at: Generated<Date>;
  };
  engagement_care_note_photo: {
    photo_id: Buffer;
    note_id: Buffer | null;
    appointment_id: Buffer;
    business_id: Buffer;
    holder_consumer_id: Buffer;
    author_account_id: Buffer;
    key_ref: Buffer;
    object_ref: string;
    content_type: string;
    position: number | null;
    cipher_bytes: Buffer;
    created_at: Generated<Date>;
  };
  engagement_care_alert: {
    alert_id: Buffer;
    consumer_id: Buffer;
    business_id: Buffer;
    author_id: Buffer;
    body: string;
    state: CareAlertState;
    key_ref: Buffer;
    deactivated_by: Buffer | null;
    deactivated_at: Date | null;
    created_at: Generated<Date>;
  };
  engagement_records_profile: {
    business_id: Buffer;
    consumer_id: Buffer;
    preferred_name: string | null;
    preferred_professional_id: Buffer | null;
    operational_note: string | null;
    /** `json`: chega já convertido do mysql2 e é gravado como texto. */
    tags: unknown;
    updated_at: Generated<Date>;
  };
  engagement_records_contact: {
    consumer_id: Buffer;
    display_name: string | null;
    display_name_norm: string | null;
    phone_masked: string | null;
    synced_at: Date;
  };
  engagement_records_payment: {
    payment_id: string;
    appointment_id: Buffer | null;
    amount_cents: bigint | string;
    refunded_cents: bigint | string;
    voided: number | boolean;
    paid_at: Date | null;
  };
  engagement_records_series: {
    series_id: Buffer;
    consumer_id: Buffer;
    state: string;
    last_event_at: Date;
  };
  engagement_records_balance: {
    account_id: Buffer;
    business_id: Buffer;
    consumer_id: Buffer;
    balance: number;
    expires_at: Date | null;
    last_event_at: Date;
  };
}

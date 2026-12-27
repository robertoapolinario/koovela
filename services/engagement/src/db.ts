import type { Generated } from 'kysely';

/** Tabelas globais do domínio, em `koovela_platform` (migrações 0002 e 0004). */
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
}

export type RatingScope = 'business' | 'branch' | 'professional';

export type ReviewState = 'scheduled' | 'published' | 'private' | 'removed';
/** Quem respondeu pelo estabelecimento. */
export type ReplyRole = 'owner' | 'branch_manager' | 'professional';
export type RequestStage = 'request' | 'reminder' | 'done';

/** Tabelas do domínio no schema do tenant (migrações 0001, 0003 e 0005). */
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
    removed_by: Generated<string | null>;
    created_at: Generated<Date>;
  };
}

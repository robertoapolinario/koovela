import type { Generated } from 'kysely';

/** Tabela global do domínio, em `koovela_platform` (migração 0002). */
export interface EngagementGlobalDb {
  engagement_appointment_tenant: {
    appointment_id: Buffer;
    tenant_id: Buffer;
  };
}

export type ReviewState = 'scheduled' | 'private' | 'removed';
export type RequestStage = 'request' | 'reminder' | 'done';

/** Tabelas do domínio no schema do tenant (migração 0001). */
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

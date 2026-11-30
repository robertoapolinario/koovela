import type { Generated } from 'kysely';

/** Tabelas do `tenancy` em `koovela_platform` (migrations/0001_platform_registry.ts; data-model §1). */
export const TENANT_STATES = ['provisioning', 'active', 'migration_pending', 'suspended', 'archived', 'provisioning_failed'] as const;
export type TenantState = (typeof TENANT_STATES)[number];
export type ActorType = 'system' | 'sre' | 'service';
export const PROVISIONING_STATUSES = ['pending', 'running', 'succeeded', 'failed'] as const;
export type ProvisioningStatus = (typeof PROVISIONING_STATUSES)[number];
export type MigrationRunKind = 'apply' | 'reprocess' | 'rollback';
/** data-model.md `ops_action_log.action`. */
export const OPS_ACTIONS = ['provision', 'reprocess', 'rollback', 'suspend', 'reactivate', 'archive', 'restore_approve', 'purge'] as const;
export type OpsActionName = (typeof OPS_ACTIONS)[number];
export type MigrationRunStatus = 'running' | 'canary_failed' | 'completed' | 'completed_with_failures' | 'failed';

export interface TenancyDb {
  tenancy_tenant: {
    tenant_id: Buffer;
    schema_name: string;
    state: TenantState;
    state_reason: string | null;
    synthetic: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
    last_migrated_at: Date | null;
  };
  tenancy_tenant_restore: {
    restore_id: Buffer;
    tenant_id: Buffer;
    restore_point: Date;
    temp_schema: string;
    status: 'restoring' | 'ready_for_review' | 'approved' | 'swapped' | 'discarded' | 'failed';
    approved_by: string | null;
    cleanup_due_at: Date | null;
  };
  tenancy_tenant_suspension: {
    suspension_id: Buffer;
    tenant_id: Buffer;
    reason: string;
    source: string;
    started_at: Date;
    ended_at: Date | null;
  };
  tenancy_tenant_state_transition: {
    transition_id: Buffer;
    tenant_id: Buffer;
    from_state: TenantState | null;
    to_state: TenantState;
    actor_type: ActorType;
    actor_id: string;
    reason: string;
    correlation_id: Buffer;
    occurred_at: Date;
  };
  tenancy_tenant_domain_version: {
    tenant_id: Buffer;
    domain: string;
    version: number;
    phase: 'expand' | 'migrate' | 'contract';
    applied_at: Date;
  };
  tenancy_provisioning_request: {
    request_id: Buffer;
    tenant_id: Buffer;
    idempotency_key: string;
    attempts: Generated<number>;
    status: ProvisioningStatus;
    last_error_code: string | null;
    started_at: Date | null;
    finished_at: Date | null;
  };
  tenancy_migration_run: {
    run_id: Buffer;
    environment: string;
    kind: MigrationRunKind;
    /** JSON `{ domínio: versão }` (data-model.md `migration_run.target`). */
    target: string;
    canary_size: number;
    status: MigrationRunStatus;
    succeeded: Generated<number>;
    failed: Generated<number>;
    pending: Generated<number>;
    started_by: string;
    started_at: Date;
    finished_at: Date | null;
    heartbeat_at: Date;
  };
  tenancy_global_space: {
    name: 'koovela_identity' | 'koovela_platform' | 'koovela_projections';
    owner_domain: string;
    version: Generated<number>;
  };
  tenancy_migration_tenant_result: {
    run_id: Buffer;
    tenant_id: Buffer;
    domain: string;
    version: number;
    from_version: number | null;
    result: 'succeeded' | 'failed' | 'skipped';
    error_code: string | null;
    error_detail: string | null;
    duration_ms: number;
  };
  tenancy_ops_action_log: {
    action_id: Buffer;
    actor_id: string;
    action: OpsActionName;
    target_tenant_id: Buffer | null;
    target_run_id: Buffer | null;
    justification: string;
    ip: string;
    request_id: string;
    correlation_id: Buffer | null;
    idempotency_key: string | null;
    occurred_at: Date;
  };
  tenancy_outbox: {
    event_id: string;
    event_type: string;
    exchange: string;
    payload: string;
    headers: string;
    created_at: Generated<Date>;
    published_at: Date | null;
    attempts: Generated<number>;
  };
  // ---------------------------------------------------------------- spec 005 (migrations/0005)
  tenancy_slug_registry: {
    slug: string;
    kind: Generated<'business'>;
    tenant_id: Buffer;
    business_id: Buffer | null;
    state: SlugState;
    redirect_to: string | null;
    reserved_at: Generated<Date>;
    changed_by: Buffer | null;
    change_reason: string | null;
    changed_at: Date | null;
  };
  tenancy_reserved_term: { term: string; kind: 'route' | 'offensive' | 'trademark'; added_by: string; added_at: Generated<Date> };
  tenancy_vertical: {
    vertical_code: string;
    cluster: string;
    category: string;
    vocabulary: string | { customer_label: string };
    default_fields: string | Record<string, unknown>;
    price_display: 'public' | 'never';
    health_restrictions: boolean | number;
    phase: string;
    enabled: boolean | number;
  };
  tenancy_terms_document: { document_type: 'terms' | 'privacy'; version: string; url: string; sha256: string; effective_at: Date };
  tenancy_setting: { setting_key: string; value: string | Record<string, unknown>; version: number; updated_by: Buffer; updated_at: Generated<Date> };
  tenancy_crypto_key: { version: number; wrapped_dek: string; created_at: Generated<Date> };
  tenancy_onboarding: {
    tenant_id: Buffer;
    account_id: Buffer;
    idempotency_key: string;
    path: 'solo' | 'network';
    business_id: Buffer;
    branch_id: Buffer | null;
    business_name: string;
    vertical_code: string;
    slug: string;
    solo_location: string | null;
    state: 'pending' | 'completed' | 'failed';
    last_error: string | null;
    created_at: Generated<Date>;
    completed_at: Date | null;
    background_notified_at: Date | null;
  };
}

export type SlugState = 'reserved' | 'active' | 'redirect' | 'blocked';

/** `koovela_projections.tenancy_business_slug` (spec 003 T061; dono de escrita: `tenancy`). */
export interface ProjectionsDb {
  tenancy_business_slug: { slug: string; tenant_id: Buffer; business_id: Buffer | null; state: SlugState; redirect_to: string | null; updated_at: Generated<Date> };
}

export type BusinessState = 'draft' | 'published' | 'unpublished';
export type BranchState = 'draft' | 'active' | 'paused' | 'closed';

/** Tabelas do `tenancy` no schema do tenant (migrations/0006; data-model.md §1). */
export interface TenantSchemaDb {
  tenancy_client_profile: {
    tenant_id: Buffer;
    person_type: 'individual' | 'company' | null;
    document: string | null;
    document_hmac: Buffer | null;
    legal_name: string | null;
    trade_name: string | null;
    fiscal_address: string | null;
    onboarding_path: 'solo' | 'network';
    acquisition_channel: Generated<'organic' | 'qr_link' | 'partner' | 'sales' | 'paid_ads' | 'other'>;
    acquisition_ref: string | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  tenancy_business: {
    business_id: Buffer;
    name: string;
    vertical_code: string;
    slug: string;
    description: string | null;
    logo_media_id: Buffer | null;
    cover_media_id: Buffer | null;
    media: string | Record<string, unknown> | null;
    geo_lat: string | number | null;
    geo_lng: string | number | null;
    price_display: 'public' | 'never';
    health_deposit_cents: bigint | string | null;
    health_deposit_currency: string | null;
    payee_level: Generated<'business' | 'branch'>;
    state: BusinessState;
    published_at: Date | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  tenancy_branch: {
    branch_id: Buffer;
    business_id: Buffer;
    name: string;
    address: string | null;
    neighborhood: string | null;
    city: string | null;
    state_code: string | null;
    geo_lat: string | number | null;
    geo_lng: string | number | null;
    public_geo_lat: string | number | null;
    public_geo_lng: string | number | null;
    address_visibility: Generated<'full' | 'neighborhood'>;
    accessibility: string | string[] | null;
    contact_phone: string | null;
    show_phone: Generated<boolean | number>;
    timezone: Generated<string>;
    slug: string | null;
    state: BranchState;
    cloned_from_branch_id: Buffer | null;
    hours_version: Generated<number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  tenancy_opening_hours: { branch_id: Buffer; weekday: number; start_local: string; end_local: string };
  tenancy_hours_exception: {
    exception_id: Buffer;
    branch_id: Buffer;
    date: string | Date;
    kind: 'closed' | 'special_hours';
    intervals: string | { start: string; end: string }[];
    source: 'suggested_holiday' | 'manual';
    holiday_code: string | null;
    confirmed: boolean | number;
  };
  tenancy_terms_acceptance: { acceptance_id: Buffer; document_type: 'terms' | 'privacy'; version: string; document_sha256: string; person_id: Buffer; ip: string; device: string; accepted_at: Date };
  tenancy_onboarding_progress: { tenant_id: Buffer; path: 'solo' | 'network'; steps: string | Record<string, string>; current_step: string; updated_at: Generated<Date> };
  tenancy_publication_readiness: {
    business_id: Buffer;
    terms_ok: Generated<boolean | number>;
    has_published_service: Generated<boolean | number>;
    has_professional_with_hours: Generated<boolean | number>;
    kyc_approved: Generated<boolean | number>;
    subscription_state: Generated<string>;
    updated_at: Generated<Date>;
  };
  tenancy_page_visit_daily: { business_id: Buffer; branch_key: Buffer; source: 'link' | 'qr' | 'direct'; date: string | Date; visits: number };
  tenancy_outbox: TenancyDb['tenancy_outbox'];
  tenancy_inbox: { event_id: string; consumer: string; processed_at: Generated<Date> };
}

/** Colunas 🔒 do `tenancy` (data-model.md): nunca em claro no banco. */
export const PII_COLUMNS = {
  tenancy_client_profile: ['document', 'fiscal_address'],
  tenancy_branch: ['address', 'contact_phone'],
  tenancy_terms_acceptance: ['ip', 'device'],
  tenancy_onboarding: ['solo_location'],
} as const;

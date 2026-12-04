import type { Generated } from 'kysely';

export type VersionStatus = 'scheduled' | 'current' | 'superseded' | 'replaced';
export type ItemState = 'active' | 'inactive' | 'archived';
export type Visibility = 'public' | 'internal';
export type PriceKind = 'fixed' | 'from';
export type PackageItemKind = 'service' | 'combo';
export type SellChannel = 'online_and_on_site' | 'on_site_only';
export type PackageScope = 'purchase_branch' | 'all_branches';
export type RefundRule = 'none' | 'proportional_unused' | 'proportional_minus_fee';

/** Tabelas do `catalog` em `koovela_platform` (0002_suggestions.ts). */
export interface CatalogGlobalDb {
  catalog_service_suggestion: {
    suggestion_id: Buffer;
    vertical_code: string;
    name: string;
    short_description: string;
    typical_duration_min: number;
    position: Generated<number>;
    enabled: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  catalog_outbox: {
    event_id: Buffer;
    exchange: string;
    routing_key: string;
    payload: unknown;
    tenant_id: Buffer | null;
    created_at: Generated<Date>;
    published_at: Date | null;
  };
  catalog_inbox: {
    consumer: string;
    event_id: Buffer;
    processed_at: Generated<Date>;
  };
}

/** Tabelas do `catalog` no schema do tenant (`t_<hex32>`, 0001_catalog.ts). */
export interface CatalogTenantDb {
  catalog_business_ref: {
    business_id: Buffer;
    slug: string;
    vertical_code: string;
    price_display: 'public' | 'never';
    state: 'draft' | 'published' | 'unpublished';
    updated_at: Generated<Date>;
  };
  catalog_branch_ref: {
    branch_id: Buffer;
    business_id: Buffer;
    name: string;
    slug: string | null;
    state: 'draft' | 'active' | 'paused' | 'closed';
    updated_at: Generated<Date>;
  };
  catalog_service_group: {
    group_id: Buffer;
    business_id: Buffer;
    name: string;
    position: Generated<number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  catalog_service: {
    service_id: Buffer;
    business_id: Buffer;
    group_id: Buffer | null;
    position: Generated<number>;
    name: string;
    description: string;
    visibility: Visibility;
    all_branches: Generated<boolean | number>;
    state: ItemState;
    photo_media_ids: unknown;
    photo_media_urls: unknown;
    service_location_mode: string;
    quote_mode: string;
    duration_rule: unknown;
    accepted_subject: string;
    used: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  catalog_service_version: {
    service_version_id: Buffer;
    service_id: Buffer;
    number: number;
    duration_min: number;
    prep_min: number;
    cleanup_min: number;
    price_kind: PriceKind;
    amount_cents: bigint | string;
    currency: string;
    valid_from: Date;
    status: VersionStatus;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  catalog_service_branch: {
    service_id: Buffer;
    branch_id: Buffer;
    available: Generated<boolean | number>;
    updated_at: Generated<Date>;
  };
  catalog_branch_price_version: {
    version_id: Buffer;
    service_id: Buffer;
    branch_id: Buffer;
    number: number;
    amount_cents: bigint | string | null;
    currency: string | null;
    valid_from: Date;
    status: VersionStatus;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  catalog_combo: {
    combo_id: Buffer;
    business_id: Buffer;
    name: string;
    visibility: Visibility;
    professional_rule: 'same_for_all' | 'per_step';
    state: ItemState;
    used: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  catalog_combo_version: {
    combo_version_id: Buffer;
    combo_id: Buffer;
    number: number;
    amount_cents: bigint | string;
    currency: string;
    gap_min: number;
    valid_from: Date;
    status: VersionStatus;
    sum_single_cents: bigint | string;
    discount_cents: bigint | string;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  catalog_combo_step: {
    combo_version_id: Buffer;
    position: number;
    service_id: Buffer;
    service_version_id: Buffer;
    discount_share_cents: bigint | string;
  };
  catalog_combo_step_candidate: {
    combo_version_id: Buffer;
    position: number;
    professional_id: Buffer;
  };
  catalog_package: {
    package_id: Buffer;
    business_id: Buffer;
    name: string;
    item_kind: PackageItemKind;
    item_id: Buffer;
    visibility: Visibility;
    sell_channel: SellChannel;
    state: ItemState;
    used: Generated<boolean | number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  catalog_package_version: {
    package_version_id: Buffer;
    package_id: Buffer;
    number: number;
    sessions: number;
    amount_cents: bigint | string;
    currency: string;
    validity_days: number;
    scope: PackageScope;
    refund_rule: RefundRule;
    refund_fee_cents: bigint | string | null;
    valid_from: Date;
    status: VersionStatus;
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  catalog_outbox: CatalogGlobalDb['catalog_outbox'];
  catalog_inbox: CatalogGlobalDb['catalog_inbox'];
}

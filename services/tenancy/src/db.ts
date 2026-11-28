import type { Generated } from 'kysely';

/** Tabelas do `tenancy` em `koovela_platform` (migrations/0001_platform_registry.ts; data-model §1). */
export const TENANT_STATES = ['provisioning', 'active', 'migration_pending', 'suspended', 'archived', 'provisioning_failed'] as const;
export type TenantState = (typeof TENANT_STATES)[number];
export type ActorType = 'system' | 'sre' | 'service';
export const PROVISIONING_STATUSES = ['pending', 'running', 'succeeded', 'failed'] as const;
export type ProvisioningStatus = (typeof PROVISIONING_STATUSES)[number];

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
  tenancy_migration_tenant_result: {
    run_id: Buffer;
    tenant_id: Buffer;
    domain: string;
    version: number;
    result: 'succeeded' | 'failed' | 'skipped';
    error_code: string | null;
    error_detail: string | null;
    duration_ms: number;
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
}

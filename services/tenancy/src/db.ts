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
}

import type { Generated } from 'kysely';

/** Tabelas do `tenancy` em `koovela_platform` (migrations/0001_platform_registry.ts; data-model §1). */
export const TENANT_STATES = ['provisioning', 'active', 'migration_pending', 'suspended', 'archived', 'provisioning_failed'] as const;
export type TenantState = (typeof TENANT_STATES)[number];
export type ActorType = 'system' | 'sre' | 'service';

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

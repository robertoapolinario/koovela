import type { Generated } from 'kysely';

export type OccupancyKind = 'hold' | 'definitive' | 'external_block';
export type OccupancyItemKind = 'service' | 'combo';
export type OccupancyOrigin =
  | 'consumer_app'
  | 'consumer_web'
  | 'staff_panel'
  | 'pro_app'
  | 'series'
  | 'waitlist'
  | 'idle_offer'
  | 'class'
  | 'combo_swap'
  | 'lesson'
  | 'event_hold'
  | 'discovery'
  | 'campaign'
  | 'favorite';
export type OccupancyGranularity = 'cells' | 'day_period';
export type AnyProfessionalRule = 'least_busy_day';

export interface SchedulingGlobalDb {
  scheduling_outbox: {
    event_id: Buffer;
    exchange: string;
    routing_key: string;
    payload: unknown;
    tenant_id: Buffer | null;
    created_at: Generated<Date>;
    published_at: Date | null;
  };
}

export interface SchedulingProjectionsDb {
  scheduling_person_occupancy_index: {
    person_id: Buffer;
    tenant_id: Buffer;
    occupancy_id: Buffer;
    protected_start: Date;
    protected_end: Date;
    created_at: Generated<Date>;
  };
}

export interface SchedulingTenantDb {
  scheduling_settings: {
    settings_id: Buffer;
    business_id: Buffer;
    version: number;
    slot_grid_min: number;
    min_lead_min: number;
    horizon_days: number;
    consumer_picks_professional: Generated<boolean | number>;
    any_professional_rule: AnyProfessionalRule;
    valid_from: Date;
    created_at: Generated<Date>;
  };
  scheduling_occupancy: {
    occupancy_id: Buffer;
    parent_occupancy_id: Buffer | null;
    business_id: Buffer;
    branch_id: Buffer;
    professional_id: Buffer;
    person_id: Buffer | null;
    resource_id: Buffer | null;
    item_kind: OccupancyItemKind;
    item_id: Buffer | null;
    service_version_id: Buffer | null;
    subject_id: Buffer | null;
    duration_rule_version_id: Buffer | null;
    protected_start: Date;
    protected_end: Date;
    shown_start: Date;
    shown_end: Date;
    kind: OccupancyKind;
    expires_at: Date | null;
    extended: Generated<boolean | number>;
    origin: OccupancyOrigin;
    appointment_id: Buffer | null;
    step_index: number | null;
    consumer_id: Buffer | null;
    override_reason: string | null;
    created_by: Buffer | null;
    capacity_unit: Generated<number>;
    granularity: OccupancyGranularity;
    created_at: Generated<Date>;
    confirmed_at: Date | null;
    released_at: Date | null;
    release_reason: string | null;
  };
  scheduling_occupancy_cell: {
    professional_id: Buffer;
    cell_start: Date;
    occupancy_id: Buffer;
  };
  scheduling_resource_cell: {
    resource_id: Buffer;
    cell_start: Date;
    occupancy_id: Buffer;
  };
  scheduling_consumer_hold_counter: {
    business_id: Buffer;
    consumer_id: Buffer;
    active_holds: number;
    updated_at: Generated<Date>;
  };
  scheduling_outbox: {
    event_id: string;
    event_type: string;
    exchange: string;
    payload: unknown;
    headers: unknown;
    created_at: Generated<Date>;
    published_at: Date | null;
    attempts: Generated<number>;
  };
  scheduling_inbox: {
    consumer: string;
    event_id: string;
    processed_at: Generated<Date>;
  };
}

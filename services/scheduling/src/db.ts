import type { Generated } from 'kysely';
import type { AppointmentState, TransitionActor } from '@koovela/domain-appointment-state';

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

export type AppointmentOrigin =
  | 'link'
  | 'qr'
  | 'direct'
  | 'manual'
  | 'series'
  | 'waitlist'
  | 'idle_offer'
  | 'discovery'
  | 'campaign'
  | 'favorite'
  | 'lesson';
export type AppointmentChannel = 'consumer_app' | 'consumer_web' | 'staff_panel' | 'pro_app';
export type AffectedCause = 'schedule' | 'time_off' | 'block' | 'swap' | 'branch_hours';
export type AffectedResolution = 'rescheduled' | 'professional_changed' | 'cancelled' | 'kept';
export type PendingResolution = 'checked_in_late' | 'no_show' | 'cancelled';

/** Séries recorrentes (spec 013, data-model.md). */
export type SeriesState = 'active' | 'paused' | 'paused_for_no_shows' | 'awaiting_payment' | 'ended';
export type SeriesPaymentMode = 'deposit_per_occurrence' | 'package' | 'on_site';
export type SeriesEndReason = 'finished' | 'manual' | 'professional_left' | 'consumer_deleted';
export type SeriesFrequency = 'weekly' | 'every_2_weeks' | 'every_3_weeks' | 'every_4_weeks' | 'monthly_by_weekday_position';
export type SeriesOccurrenceState = 'planned' | 'materialized' | 'in_conflict' | 'skipped';
export type SeriesScope = 'this' | 'this_and_following' | 'whole_series';
export type SeriesChangeKind =
  | 'create'
  | 'reschedule'
  | 'cancel'
  | 'pause'
  | 'resume'
  | 'transfer_professional'
  | 'end'
  | 'change_payment'
  | 'choose_alternative'
  | 'pause_for_no_shows'
  | 'await_payment';

/** Fila de espera (spec 014, data-model.md). */
export type SlotOfferState = 'sent' | 'accepted' | 'lost' | 'expired' | 'declined';
export type WaitlistEntryState = 'active' | 'offered' | 'fulfilled' | 'cancelled' | 'expired' | 'closed_auto';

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
  /** Tenants das entradas de fila do consumidor (spec 014, migração 0013). */
  scheduling_waitlist_consumer_index: {
    consumer_id: Buffer;
    entry_id: Buffer;
    tenant_id: Buffer;
  };
  /** Formas de multa permitidas pelo back-office (spec 010, T009, migração 0025). */
  scheduling_policy_fee_forms: {
    setting_key: string;
    allowed_forms: string;
    updated_at: Date;
  };
  /** Limites do horário ocioso definidos pela Gestão (spec 014, migração 0019); vale a versão mais nova. */
  scheduling_idle_platform_limits: {
    version: number;
    max_discount_bps: number;
    lead_min_hours: number;
    lead_max_hours: number;
    max_offers_per_week: number;
    eligible_since_days: number;
    /** Nulo nos valores iniciais. */
    created_by: Buffer | null;
    created_at: Generated<Date>;
  };
  /** Negócios em que o consumidor já escolheu sobre ofertas (spec 014, migração 0017). */
  scheduling_offer_optin_index: {
    consumer_id: Buffer;
    business_id: Buffer;
    tenant_id: Buffer;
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
  scheduling_consumer_appointments_index: {
    consumer_id: Buffer;
    tenant_id: Buffer;
    appointment_id: Buffer;
    item_kind: OccupancyItemKind;
    item_id: Buffer;
    business_name: string;
    business_slug: string;
    branch_id: Buffer;
    branch_name: string;
    service_name: string;
    professional_id: Buffer;
    professional_display_name: string;
    start_at: Date;
    end_at: Date;
    timezone: string;
    state: AppointmentState;
    establishment_unavailable: Generated<boolean | number>;
    allowed_actions: unknown;
    updated_at: Generated<Date>;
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
  scheduling_appointment: {
    appointment_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    consumer_id: Buffer;
    subject_id: Buffer | null;
    professional_id: Buffer;
    item_kind: OccupancyItemKind;
    item_id: Buffer;
    start_at: Date;
    end_at: Date;
    timezone: string;
    state: AppointmentState;
    origin_ref: string | null;
    origin: AppointmentOrigin;
    channel: AppointmentChannel;
    consumer_chose_professional: boolean | number;
    note: string | null;
    occupancy_id: Buffer | null;
    rescheduled_from_id: Buffer | null;
    price_snapshot_cents: bigint | string;
    currency: string;
    gift_card_applied_cents: Generated<bigint | string>;
    gift_card_id: Buffer | null;
    campaign_discount_cents: Generated<bigint | string>;
    campaign_id: Buffer | null;
    loyalty_discount_cents: Generated<bigint | string>;
    loyalty_redemption_id: Buffer | null;
    /** Desconto do horário ocioso congelado no aceite (spec 014, migração 0018); `price_snapshot_cents` já é o líquido. */
    idle_discount_cents: Generated<bigint | string>;
    final_amount_cents: bigint | string | null;
    frozen: unknown;
    checked_in_at: Date | null;
    checked_out_at: Date | null;
    recorded_offline: Generated<boolean | number>;
    created_by: Buffer;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  scheduling_appointment_step: {
    appointment_id: Buffer;
    step_index: number;
    service_id: Buffer;
    service_version_id: Buffer;
    start_at: Date;
    end_at: Date;
    occupancy_id: Buffer;
    checked_in_at: Date | null;
    checked_out_at: Date | null;
  };
  scheduling_appointment_transition: {
    transition_id: Buffer;
    appointment_id: Buffer;
    from_state: AppointmentState | null;
    to_state: AppointmentState;
    actor_type: TransitionActor;
    actor_id: Buffer;
    origin: string;
    reason: string | null;
    occurred_at: Date;
    correlation_id: Buffer;
  };
  scheduling_consumer_future_counter: {
    business_id: Buffer;
    consumer_id: Buffer;
    future_count: number;
    updated_at: Generated<Date>;
  };
  scheduling_client_link: {
    consumer_id: Buffer;
    first_appointment_at: Date;
    display_name_cache: string;
    pre_registered: boolean | number;
    updated_at: Generated<Date>;
  };
  scheduling_pending_record: {
    appointment_id: Buffer;
    local_date: string | Date;
    resolution: PendingResolution | null;
    resolved_by: Buffer | null;
    resolved_at: Date | null;
  };
  scheduling_affected_appointment: {
    appointment_id: Buffer;
    cause: AffectedCause;
    detected_at: Date;
    resolution: AffectedResolution | null;
    resolved_at: Date | null;
  };
  scheduling_appointment_concluded_lock: {
    appointment_id: Buffer;
    concluded_at: Date;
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
  scheduling_policy: {
    policy_id: Buffer;
    business_id: Buffer;
    created_at: Generated<Date>;
  };
  scheduling_policy_version: {
    policy_version_id: Buffer;
    policy_id: Buffer;
    number: number;
    free_cancel_hours: number;
    free_reschedule_hours: number;
    reschedule_limit: number | null;
    // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
    late_cancel_fee_pct: number;
    // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
    no_show_fee_pct: number;
    grace_minutes: number;
    block_app_cancel_outside_window: number | boolean;
    fee_form: 'retain_deposit' | 'retain_deposit_and_charge_card' | 'record_only';
    deposit_kind: 'percent' | 'fixed';
    deposit_value: bigint;
    deposit_payment_minutes: number;
    require_deposit_after_no_shows: number | null;
    display_text: string;
    display_text_sha256: string;
    valid_from: Date;
    status: 'scheduled' | 'active' | 'superseded';
    author_id: Buffer;
    created_at: Generated<Date>;
  };
  scheduling_policy_service_deposit_mode: {
    policy_version_id: Buffer;
    service_id: Buffer;
    mode: 'none' | 'all' | 'new_or_recent_no_show';
  };
  scheduling_policy_exception: {
    policy_version_id: Buffer;
    target_kind: 'service' | 'consumer';
    target_id: Buffer;
    scope: 'fee' | 'deposit' | 'both';
  };
  scheduling_policy_acceptance: {
    appointment_id: Buffer;
    policy_version_id: Buffer;
    text_sha256: string;
    ip: string | null;
    device: string | null;
    accepted_at: Date;
    channel: 'consumer' | 'staff_informed';
    staff_id: Buffer | null;
  };
  scheduling_policy_fee: {
    fee_id: Buffer;
    appointment_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    consumer_id: Buffer;
    kind: 'late_cancel' | 'no_show';
    amount_cents: bigint;
    currency: string;
    form: 'retain_deposit' | 'retain_deposit_and_charge_card' | 'record_only';
    state: 'applied' | 'suspended' | 'charged' | 'reverted' | 'waived';
    reason: string | null;
    decided_by: Buffer | null;
    decided_at: Date | null;
    created_at: Generated<Date>;
  };
  scheduling_no_show_counter: {
    business_id: Buffer;
    consumer_id: Buffer;
    count: number;
    last_dates: unknown;
    updated_at: Generated<Date>;
  };
  scheduling_policy_dispute: {
    dispute_id: Buffer;
    fee_id: Buffer | null;
    appointment_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    consumer_id: Buffer;
    kind: 'fee' | 'not_served';
    text: string;
    opened_at: Date;
    due_at: Date;
    state: 'open' | 'accepted' | 'rejected' | 'auto_accepted';
    response: string | null;
    decided_by: Buffer | null;
    decided_at: Date | null;
  };
  scheduling_series: {
    series_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    consumer_id: Buffer;
    origin_appointment_id: Buffer;
    payment_mode: SeriesPaymentMode;
    package_account_id: Buffer | null;
    card_authorization_ref: string | null;
    state: SeriesState;
    paused_from: Date | null;
    paused_until: Date | null;
    consecutive_no_shows: number;
    end_reason: SeriesEndReason | null;
    /** Aviso de mudança de preço ou política (T040; D59). */
    price_notice_key: string | null;
    price_notice_at: Date | null;
    price_notice_applied_at: Date | null;
    /** Último dia do vínculo do profissional da série (T044; REQ-SER-042); nulo sem término. */
    professional_ends_on: string | null;
    created_by: Buffer;
    created_by_kind: 'consumer' | 'staff';
    created_at: Date;
    updated_at: Date;
  };
  scheduling_series_rule_version: {
    rule_version_id: Buffer;
    series_id: Buffer;
    valid_from_sequence: number;
    item_kind: 'service' | 'combo';
    item_id: Buffer;
    professional_id: Buffer | null;
    anchor_date: string;
    local_time: string;
    weekday: number;
    frequency: SeriesFrequency;
    month_position: '1' | '2' | '3' | '4' | 'last' | null;
    ends: 'after_n' | 'on_date' | 'never';
    end_value: string | null;
    timezone: string;
    created_at: Date;
  };
  scheduling_series_occurrence: {
    series_id: Buffer;
    sequence: number;
    rule_version_id: Buffer;
    planned_start: Date;
    state: SeriesOccurrenceState;
    appointment_id: Buffer | null;
    has_own_time: boolean;
    conflict_alternatives: string | null;
    conflict_deadline: Date | null;
    skip_reason: 'pause' | 'conflict_unresolved' | 'no_show_pause' | null;
    /** Cobrança automática do sinal (T043): `pending` a fazer, `sent` respondida pela 012, `declined` recusada. */
    deposit_charge: Generated<'pending' | 'sent' | 'declined' | null>;
    updated_at: Date;
  };
  scheduling_series_change: {
    change_id: Buffer;
    series_id: Buffer;
    actor: Buffer | null;
    actor_kind: 'consumer' | 'staff' | 'system';
    scope: SeriesScope | null;
    from_sequence: number | null;
    previous_rule_version_id: Buffer | null;
    new_rule_version_id: Buffer | null;
    kind: SeriesChangeKind;
    at: Date;
  };
  scheduling_series_settings: {
    business_id: Buffer;
    consumer_create_allowed: boolean;
    no_show_pause_threshold: number;
    updated_by: Buffer | null;
    updated_at: Date;
  };
  /** Oferta automática à fila, por negócio (spec 014, migração 0014). */
  /** Horário liberado com rodada de ofertas a fazer; some quando a fila acaba (spec 014, US2). */
  scheduling_slot_opening: {
    opening_id: Buffer;
    branch_id: Buffer;
    professional_id: Buffer;
    free_from: Date;
    free_to: Date;
    next_run_at: Date;
    created_at: Generated<Date>;
  };
  scheduling_slot_offer: {
    offer_id: Buffer;
    /** Junta as opções (até 3) que a pessoa recebeu num aviso só. */
    offer_group_id: Buffer;
    kind: 'waitlist' | 'idle';
    business_id: Buffer;
    branch_id: Buffer;
    professional_id: Buffer;
    start_at: Date;
    end_at: Date;
    item_kind: OccupancyItemKind;
    item_id: Buffer;
    consumer_id: Buffer;
    entry_id: Buffer | null;
    round: number;
    sent_at: Date;
    expires_at: Date;
    state: SlotOfferState;
    updated_at: Date;
    /** Só nas ofertas de horário ocioso: desconto e preço já com ele, prometidos no aviso (migração 0018). */
    discount_bps: number | null;
    price_cents: bigint | string | null;
  };
  /** Versões da regra de horário ocioso do negócio; vale a de maior número (migração 0018). */
  scheduling_idle_rule_version: {
    version_id: Buffer;
    business_id: Buffer;
    number: number;
    enabled: boolean | number;
    service_ids: unknown;
    professional_ids: unknown;
    weekdays: unknown;
    time_windows: unknown;
    lead_min_hours: number;
    lead_max_hours: number;
    discount_bps: number;
    eligible_since_days: number;
    max_offers_per_consumer_week: number;
    valid_from: Date;
    author_id: Buffer;
  };
  /** Consentimento de ofertas por canal; sem linha ou com `opted_out_at`, a pessoa não recebe (REQ-FIL-040). */
  scheduling_offer_optin: {
    consumer_id: Buffer;
    business_id: Buffer;
    channel: 'push' | 'sms' | 'email';
    text_version: string;
    device: 'consumer_app' | 'consumer_web';
    opted_in_at: Date;
    opted_out_at: Date | null;
  };
  scheduling_waitlist_settings: {
    business_id: Buffer;
    auto_offer_enabled: boolean | number;
    updated_by: Buffer | null;
    updated_at: Date;
  };
  scheduling_waitlist_entry: {
    entry_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    consumer_id: Buffer;
    item_kind: OccupancyItemKind;
    item_id: Buffer;
    /** Nulo é qualquer profissional. */
    professional_id: Buffer | null;
    period_from: string;
    period_to: string;
    day_window: string | null;
    queued_at: Date;
    /** Fim do último dia do período, no fuso da filial. */
    expires_at: Date;
    state: WaitlistEntryState;
    updated_at: Generated<Date>;
  };
}

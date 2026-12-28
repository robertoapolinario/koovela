import type { Generated } from 'kysely';

/** Tabelas globais do domínio, em `koovela_platform` (migração 0002). `json` chega já convertido do mysql2. */
export interface NotificationGlobalDb {
  notification_preference: {
    id: Buffer;
    consumer_id: Buffer;
    group: string;
    channels: unknown;
    updated_at: Generated<Date>;
  };
  notification_destination: {
    id: Buffer;
    consumer_id: Buffer;
    channel: string;
    token_or_endpoint: string;
    metadata: unknown;
    state: Generated<string>;
    suspend_reason: string | null;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  notification_inbox_item: {
    id: Buffer;
    consumer_id: Buffer;
    tenant_id: Buffer | null;
    type_code: string;
    title: string;
    body: string;
    manage_url: string | null;
    read_at: Date | null;
    created_at: Generated<Date>;
  };
  notification_unsubscribe: {
    id: Buffer;
    consumer_id: Buffer;
    tenant_id: Buffer | null;
    group: string;
    channel: string | null;
    unsubscribed_at: Generated<Date>;
  };
  notification_type: {
    code: string;
    group: string;
    recipients: unknown;
    urgent: Generated<boolean | number>;
    allowed_channels: unknown;
    active: Generated<boolean | number>;
    created_at: Generated<Date>;
  };
  notification_template_version: {
    id: Buffer;
    code: string;
    channel: string;
    locale: Generated<string>;
    version: number;
    subject: string | null;
    body: string;
    variables: unknown;
    valid_from: Generated<Date>;
    created_by: string;
    created_at: Generated<Date>;
  };
  notification_channel_policy: {
    id: Buffer;
    version: number;
    order: unknown;
    active: Generated<boolean | number>;
    created_by: string;
    created_at: Generated<Date>;
  };
  notification_limit: {
    id: Buffer;
    scope: string;
    scope_id: string | null;
    channel: string;
    daily_limit: number;
    monthly_limit: number;
    updated_by: string;
    updated_at: Generated<Date>;
  };
}

/** Tabelas do domínio no schema do tenant (migração 0003). */
export interface NotificationTenantDb {
  notification_inbox: {
    consumer: string;
    event_id: string;
    processed_at: Generated<Date>;
  };
  notification_manage_link: {
    id: Buffer;
    appointment_id: Buffer;
    consumer_id: Buffer;
    token_hash: string;
    expires_at: Date;
    revoked_at: Date | null;
    uses: Generated<number>;
    created_at: Generated<Date>;
  };
  notification_attendance_confirmation: {
    id: Buffer;
    appointment_id: Buffer;
    consumer_id: Buffer;
    channel: string;
    confirmed_at: Generated<Date>;
  };
  notification_settings: {
    tenant_id: Buffer;
    reminders: unknown;
    quiet_start: Generated<string>;
    quiet_end: Generated<string>;
    short_note: string | null;
    discreet_service_ids: unknown;
    owner_daily_digest: Generated<boolean | number>;
    updated_at: Generated<Date>;
  };
  notification_message: {
    id: Buffer;
    idempotency_key: string;
    type_code: string;
    recipient_id: Buffer;
    appointment_id: Buffer | null;
    state: Generated<MessageState>;
    context: unknown;
    attempts: Generated<number>;
    next_attempt_at: Date | null;
    created_at: Generated<Date>;
  };
  notification_delivery: {
    id: Buffer;
    message_id: Buffer;
    channel: string;
    provider: string;
    provider_ref: string | null;
    state: string;
    failure_reason: string | null;
    cost_cents: Generated<number>;
    created_at: Generated<Date>;
    updated_at: Generated<Date>;
  };
  notification_scheduled_reminder: {
    id: Buffer;
    appointment_id: Buffer;
    consumer_id: Buffer;
    index: number;
    due_at: Date;
    state: Generated<'pending' | 'sent' | 'cancelled'>;
    created_at: Generated<Date>;
  };
  notification_usage_daily: {
    day: Date | string;
    channel: string;
    sent_count: Generated<number>;
    cost_cents: Generated<number>;
  };
  notification_appointment_ref: {
    appointment_id: Buffer;
    consumer_id: Buffer;
    business_id: Buffer;
    branch_id: Buffer;
    item_kind: string;
    item_id: Buffer;
    start_at: Date;
    timezone: string;
    state: string;
    last_event_at: Date;
  };
  notification_series_ref: {
    series_id: Buffer;
    consumer_id: Buffer;
  };
}

/**
 * `queued` espera envio; `preparing` está sendo montada e volta para a fila se o processo cair; `sending` já
 * pode ter saído pelo provedor e nunca é reenviada; `sent`, `failed` e `skipped` são finais.
 */
export type MessageState = 'queued' | 'preparing' | 'sending' | 'sent' | 'failed' | 'skipped';

/** O mysql2 devolve `json` convertido; em dialeto que devolve texto, converte aqui. */
export const fromJson = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

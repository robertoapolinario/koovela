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
}

/** Tabelas do domínio no schema do tenant (migração 0003). */
export interface NotificationTenantDb {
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
}

/** O mysql2 devolve `json` convertido; em dialeto que devolve texto, converte aqui. */
export const fromJson = <T>(v: unknown): T => (typeof v === 'string' ? (JSON.parse(v) as T) : (v as T));

import { type Kysely, sql } from 'kysely';

export const phase = 'expand';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS notification_settings (
      tenant_id UUID PRIMARY KEY,
      reminders INTEGER[] NOT NULL DEFAULT '{1440,120}',
      quiet_start TEXT NOT NULL DEFAULT '21:00',
      quiet_end TEXT NOT NULL DEFAULT '08:00',
      short_note TEXT,
      discreet_service_ids UUID[] NOT NULL DEFAULT '{}',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_message (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      idempotency_key TEXT NOT NULL UNIQUE,
      type_code TEXT NOT NULL,
      recipient_id UUID NOT NULL,
      appointment_id UUID,
      state TEXT NOT NULL DEFAULT 'queued',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_delivery (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      message_id UUID NOT NULL REFERENCES notification_message(id),
      channel TEXT NOT NULL CHECK (channel IN ('push', 'sms', 'email', 'whatsapp', 'inbox')),
      provider TEXT NOT NULL,
      provider_ref TEXT,
      state TEXT NOT NULL CHECK (state IN ('queued', 'sent', 'delivered', 'failed', 'bounced')),
      failure_reason TEXT,
      cost_cents INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_scheduled_reminder (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id UUID NOT NULL,
      consumer_id UUID NOT NULL,
      "index" INTEGER NOT NULL CHECK ("index" BETWEEN 1 AND 3),
      due_at TIMESTAMPTZ NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (appointment_id, "index")
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_manage_link (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id UUID NOT NULL,
      consumer_id UUID NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      uses INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_attendance_confirmation (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id UUID NOT NULL UNIQUE,
      consumer_id UUID NOT NULL,
      channel TEXT NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_usage_daily (
      day DATE NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('push', 'sms', 'email', 'whatsapp')),
      sent_count INTEGER NOT NULL DEFAULT 0,
      cost_cents INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, channel)
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS notification_outbox (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type TEXT NOT NULL,
      payload JSONB NOT NULL,
      published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS notification_outbox`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_usage_daily`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_attendance_confirmation`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_manage_link`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_scheduled_reminder`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_delivery`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_message`.execute(db);
  await sql`DROP TABLE IF EXISTS notification_settings`.execute(db);
}

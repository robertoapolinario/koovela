import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS koovela_identity.notification_preference (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      consumer_id UUID NOT NULL,
      "group" TEXT NOT NULL CHECK ("group" IN ('essential', 'operational', 'engagement', 'marketing', 'promotional')),
      channels TEXT[] NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (consumer_id, "group")
    );

    CREATE TABLE IF NOT EXISTS koovela_identity.notification_destination (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      consumer_id UUID NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('push', 'webpush')),
      token_or_endpoint TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suspended')),
      suspend_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (consumer_id, channel, token_or_endpoint)
    );

    CREATE TABLE IF NOT EXISTS koovela_identity.notification_inbox_item (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      consumer_id UUID NOT NULL,
      tenant_id UUID,
      type_code TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      manage_url TEXT,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS koovela_identity.notification_unsubscribe (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      consumer_id UUID NOT NULL,
      tenant_id UUID,
      "group" TEXT NOT NULL,
      channel TEXT,
      unsubscribed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (consumer_id, tenant_id, "group", channel)
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DROP TABLE IF EXISTS koovela_identity.notification_unsubscribe;
    DROP TABLE IF EXISTS koovela_identity.notification_inbox_item;
    DROP TABLE IF EXISTS koovela_identity.notification_destination;
    DROP TABLE IF EXISTS koovela_identity.notification_preference;
  `.execute(db);
}

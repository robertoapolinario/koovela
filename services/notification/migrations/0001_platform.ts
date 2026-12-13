import { type Kysely, sql } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS koovela_platform.notification_type (
      code TEXT PRIMARY KEY,
      "group" TEXT NOT NULL CHECK ("group" IN ('essential', 'operational', 'engagement', 'marketing', 'promotional')),
      recipients TEXT[] NOT NULL,
      urgent BOOLEAN NOT NULL DEFAULT false,
      allowed_channels TEXT[] NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS koovela_platform.notification_template_version (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code TEXT NOT NULL REFERENCES koovela_platform.notification_type(code),
      channel TEXT NOT NULL CHECK (channel IN ('push', 'sms', 'email', 'whatsapp', 'inbox')),
      locale TEXT NOT NULL DEFAULT 'pt-BR',
      version INTEGER NOT NULL,
      subject TEXT,
      body TEXT NOT NULL,
      variables JSONB NOT NULL DEFAULT '[]'::jsonb,
      valid_from TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (code, channel, locale, version)
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS koovela_platform.notification_channel_policy (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      version INTEGER NOT NULL UNIQUE,
      "order" TEXT[] NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS koovela_platform.notification_limit (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      scope TEXT NOT NULL CHECK (scope IN ('global', 'plan', 'tenant')),
      scope_id TEXT,
      channel TEXT NOT NULL CHECK (channel IN ('sms', 'whatsapp', 'email')),
      daily_limit INTEGER NOT NULL CHECK (daily_limit >= 0),
      monthly_limit INTEGER NOT NULL CHECK (monthly_limit >= 0),
      updated_by TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS koovela_platform.notification_limit`.execute(db);
  await sql`DROP TABLE IF EXISTS koovela_platform.notification_channel_policy`.execute(db);
  await sql`DROP TABLE IF EXISTS koovela_platform.notification_template_version`.execute(db);
  await sql`DROP TABLE IF EXISTS koovela_platform.notification_type`.execute(db);
}

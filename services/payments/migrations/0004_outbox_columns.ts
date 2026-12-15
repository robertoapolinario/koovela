import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_outbox
      DROP PRIMARY KEY,
      MODIFY COLUMN id CHAR(26) NULL,
      ADD COLUMN event_id CHAR(36) NOT NULL PRIMARY KEY AFTER id,
      ADD COLUMN exchange VARCHAR(128) NOT NULL DEFAULT '' AFTER event_type,
      ADD COLUMN routing_key VARCHAR(128) NOT NULL DEFAULT '' AFTER exchange,
      ADD COLUMN headers JSON NULL AFTER payload
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_outbox
      DROP PRIMARY KEY,
      DROP COLUMN headers,
      DROP COLUMN routing_key,
      DROP COLUMN exchange,
      DROP COLUMN event_id,
      MODIFY COLUMN id CHAR(26) NOT NULL PRIMARY KEY
  `.execute(db);
}

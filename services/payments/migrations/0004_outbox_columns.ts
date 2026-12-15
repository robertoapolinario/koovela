import { type Kysely, sql } from 'kysely';

export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_outbox
      ALTER COLUMN id SET DEFAULT (LEFT(UUID(), 26)),
      ADD COLUMN event_id CHAR(36) NULL,
      ADD COLUMN exchange VARCHAR(128) NOT NULL DEFAULT '',
      ADD COLUMN routing_key VARCHAR(128) NOT NULL DEFAULT '',
      ADD COLUMN headers JSON NULL,
      ADD COLUMN attempts INT NOT NULL DEFAULT 0,
      ALGORITHM=INSTANT
  `.execute(db);
  await sql`CREATE UNIQUE INDEX payments_outbox_event_id_uq ON payments_outbox (event_id) ALGORITHM=INPLACE LOCK=NONE`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP INDEX payments_outbox_event_id_uq ON payments_outbox ALGORITHM=INPLACE LOCK=NONE`.execute(db);
  await sql`
    ALTER TABLE payments_outbox
      DROP COLUMN attempts,
      DROP COLUMN headers,
      DROP COLUMN routing_key,
      DROP COLUMN exchange,
      DROP COLUMN event_id,
      ALTER COLUMN id DROP DEFAULT,
      ALGORITHM=INSTANT
  `.execute(db);
}

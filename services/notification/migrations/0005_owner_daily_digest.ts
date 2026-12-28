import { sql, type Kysely } from 'kysely';

/**
 * Persistência de `owner_daily_digest` em `notification_settings` (spec 011, REQ-NOT-052).
 * Expand: coluna com padrão `FALSE` para não enviar resumo diário sem opt-in do Proprietário.
 */
export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE notification_settings
      ADD COLUMN owner_daily_digest BOOLEAN NOT NULL DEFAULT FALSE,
      ALGORITHM=INSTANT
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE notification_settings
      DROP COLUMN owner_daily_digest,
      ALGORITHM=INSTANT
  `.execute(db);
}

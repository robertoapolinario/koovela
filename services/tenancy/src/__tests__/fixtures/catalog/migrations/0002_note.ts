import { sql, type Kysely } from 'kysely';

export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE catalog_service ADD COLUMN note VARCHAR(40) NULL, ALGORITHM=INSTANT`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE catalog_service DROP COLUMN note, ALGORITHM=INSTANT`.execute(db);
}

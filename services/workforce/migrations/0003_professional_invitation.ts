import { sql, type Kysely } from 'kysely';

export const phase = 'expand';

/** Convite enviado no cadastro (spec 007): é por ele que a pessoa que aceita chega ao cadastro certo. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workforce_professional ADD COLUMN invitation_id BINARY(16) NULL, ALGORITHM=INSTANT`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE workforce_professional DROP COLUMN invitation_id, ALGORITHM=INSTANT`.execute(db);
}

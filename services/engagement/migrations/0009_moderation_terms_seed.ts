import { sql, type Kysely } from 'kysely';
import { INITIAL_MODERATION_TERMS } from '../src/reviews/screening/initial-terms.ts';

export const phase = 'migrate';
export const space = 'koovela_platform';

/** Preenche a versão 1 da lista inicial de termos da triagem (spec 016, R6), só se ela ainda for a única e estiver vazia. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    UPDATE engagement_moderation_terms
    SET offensive = ${JSON.stringify(INITIAL_MODERATION_TERMS.offensive)},
        health = ${JSON.stringify(INITIAL_MODERATION_TERMS.health)}
    WHERE version = 1
      AND JSON_LENGTH(offensive) = 0
      AND JSON_LENGTH(health) = 0
      AND (SELECT c FROM (SELECT COUNT(*) AS c FROM engagement_moderation_terms) AS t) = 1
    LIMIT 1
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    UPDATE engagement_moderation_terms
    SET offensive = '[]',
        health = '[]'
    WHERE version = 1
      AND offensive = CAST(${JSON.stringify(INITIAL_MODERATION_TERMS.offensive)} AS JSON)
      AND health = CAST(${JSON.stringify(INITIAL_MODERATION_TERMS.health)} AS JSON)
      AND (SELECT c FROM (SELECT COUNT(*) AS c FROM engagement_moderation_terms) AS t) = 1
    LIMIT 1
  `.execute(db);
}

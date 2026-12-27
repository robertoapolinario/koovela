import { type Kysely, sql } from 'kysely';

/**
 * Declara de novo o padrão de `payments_outbox.id` com `MODIFY COLUMN`.
 *
 * A 0004 criou esse padrão com `ALTER COLUMN … SET DEFAULT (expressão)`. O MySQL 8.4 o aplica, mas o
 * `SHOW CREATE TABLE` não o mostra. Como a baseline é gerada do `SHOW CREATE TABLE`, os negócios
 * provisionados por ela nasciam sem o padrão, e todo evento gravado sem `id` falhava com
 * `ER_NO_DEFAULT_FOR_FIELD`. Esta migração corrige a baseline e também os negócios já criados.
 */
export const phase = 'expand' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_outbox
      MODIFY COLUMN id CHAR(26) NOT NULL DEFAULT (LEFT(UUID(), 26)),
      ALGORITHM=INSTANT
  `.execute(db);
}

/** Volta ao estado da 0004: o padrão continua valendo, fora do `SHOW CREATE TABLE`. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE payments_outbox ALTER COLUMN id DROP DEFAULT, ALGORITHM=INSTANT`.execute(db);
  await sql`ALTER TABLE payments_outbox ALTER COLUMN id SET DEFAULT (LEFT(UUID(), 26)), ALGORITHM=INSTANT`.execute(db);
}

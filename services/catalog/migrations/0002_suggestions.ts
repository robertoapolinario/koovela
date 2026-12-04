import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { SUGGESTIONS } from '../seeds/suggestions.ts';
import { uuidV5 } from '../src/uuid-v5.ts';

/**
 * Espaço global da spec 006 (T007; data-model.md): `koovela_platform.catalog_service_suggestion`
 * com semente idempotente por categoria da DF 4.1 (sem preço) + outbox/inbox globais do `catalog`
 * para auditoria das alterações da Gestão no back-office.
 */
export const phase = 'expand';
export const space = 'koovela_platform';
export const appendOnly = ['catalog_inbox'];

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('catalog_service_suggestion')
    .addColumn('suggestion_id', id, (c) => c.primaryKey())
    .addColumn('vertical_code', 'varchar(48)', (c) => c.notNull())
    .addColumn('name', 'varchar(80)', (c) => c.notNull())
    .addColumn('short_description', 'varchar(1000)', (c) => c.notNull())
    .addColumn('typical_duration_min', 'integer', (c) => c.notNull())
    .addColumn('position', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('enabled', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('catalog_suggestion_name_ck', sql`CHAR_LENGTH(name) BETWEEN 1 AND 80`)
    .addCheckConstraint('catalog_suggestion_dur_ck', sql`typical_duration_min BETWEEN 5 AND 720 AND typical_duration_min % 5 = 0`)
    .execute();
  await db.schema
    .createIndex('catalog_service_suggestion_vert_idx')
    .on('catalog_service_suggestion')
    .columns(['vertical_code', 'enabled', 'position'])
    .execute();

  for (const s of SUGGESTIONS) {
    const sid = uuidToBin(uuidV5(`catalog:suggestion:${s.vertical_code}:${s.name}`));
    await db
      .insertInto('catalog_service_suggestion')
      .values({
        suggestion_id: sid,
        vertical_code: s.vertical_code,
        name: s.name,
        short_description: s.short_description,
        typical_duration_min: s.typical_duration_min,
        position: s.position,
        enabled: true,
      })
      .onDuplicateKeyUpdate({
        short_description: s.short_description,
        typical_duration_min: s.typical_duration_min,
        position: s.position,
      })
      .execute();
  }

  await createOutboxTables(db, 'catalog');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'catalog');
  await db.schema.dropTable('catalog_service_suggestion').ifExists().execute();
}

import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/**
 * Tabelas de anotações de atendimento, versões, adendos, fotos cifradas e chave por registro
 * no schema do tenant (spec 020 US2, T006/T007/T018; REQ-ANO-011..014, REQ-ANO-052).
 * Nenhum índice FULLTEXT existe ou deve existir nestas tabelas.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_care_note_key')
    .addColumn('key_ref', id, (c) => c.primaryKey())
    .addColumn('wrapped_dek', 'varchar(255)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('engagement_care_note')
    .addColumn('note_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('branch_id', id, (c) => c.notNull())
    .addColumn('subject_person_id', id, (c) => c.notNull())
    .addColumn('holder_consumer_id', id, (c) => c.notNull())
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('author_professional_id', id, (c) => c.notNull())
    .addColumn('author_account_id', id, (c) => c.notNull())
    .addColumn('template_id', 'varchar(64)')
    .addColumn('body', sql`mediumtext`, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('version_count', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('saved_at', dt, (c) => c.notNull())
    .addColumn('editable_until', dt, (c) => c.notNull())
    .addColumn('key_ref', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('engagement_care_note_state_ck', sql`state IN ('draft', 'saved', 'closed')`)
    .execute();
  await db.schema
    .createIndex('ux_ecn_appt_author')
    .on('engagement_care_note')
    .columns(['appointment_id', 'author_professional_id'])
    .unique()
    .execute();
  await db.schema
    .createIndex('ix_ecn_biz_holder_saved')
    .on('engagement_care_note')
    .columns(['business_id', 'holder_consumer_id', 'saved_at'])
    .execute();

  await db.schema
    .createTable('engagement_care_note_version')
    .addColumn('version_id', id, (c) => c.primaryKey())
    .addColumn('note_id', id, (c) => c.notNull())
    .addColumn('version_num', 'integer', (c) => c.notNull())
    .addColumn('body', sql`mediumtext`, (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema
    .createIndex('ux_ecnv_note_num')
    .on('engagement_care_note_version')
    .columns(['note_id', 'version_num'])
    .unique()
    .execute();

  await db.schema
    .createTable('engagement_care_note_addendum')
    .addColumn('addendum_id', id, (c) => c.primaryKey())
    .addColumn('note_id', id, (c) => c.notNull())
    .addColumn('author_id', id, (c) => c.notNull())
    .addColumn('body', sql`mediumtext`, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema
    .createIndex('ix_ecna_note_created')
    .on('engagement_care_note_addendum')
    .columns(['note_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('engagement_care_note_photo')
    .addColumn('photo_id', id, (c) => c.primaryKey())
    .addColumn('note_id', id)
    .addColumn('appointment_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('holder_consumer_id', id, (c) => c.notNull())
    .addColumn('author_account_id', id, (c) => c.notNull())
    .addColumn('key_ref', id, (c) => c.notNull())
    .addColumn('object_ref', 'varchar(512)', (c) => c.notNull())
    .addColumn('content_type', 'varchar(64)', (c) => c.notNull())
    .addColumn('position', 'integer')
    .addColumn('cipher_bytes', sql`longblob`, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('engagement_care_note_photo_pos_ck', sql`position IS NULL OR (position >= 1 AND position <= 5)`)
    .execute();
  await db.schema
    .createIndex('ix_ecnp_note_pos')
    .on('engagement_care_note_photo')
    .columns(['note_id', 'position'])
    .execute();
  await db.schema
    .createIndex('ix_ecnp_appt')
    .on('engagement_care_note_photo')
    .column('appointment_id')
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_care_note_photo').execute();
  await db.schema.dropTable('engagement_care_note_addendum').execute();
  await db.schema.dropTable('engagement_care_note_version').execute();
  await db.schema.dropTable('engagement_care_note').execute();
  await db.schema.dropTable('engagement_care_note_key').execute();
}

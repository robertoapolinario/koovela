import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'tenant';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

/**
 * Tabelas de consentimento e configuração das anotações de atendimento no schema do tenant
 * (spec 020 US1, D73; REQ-ANO-001..003, REQ-ANO-010, REQ-ANO-050/052).
 * Nenhum índice FULLTEXT existe ou deve existir nestas tabelas.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_care_settings')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('notes_enabled', 'boolean', (c) => c.notNull())
    .addColumn('template_set_id', id)
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  await db.schema
    .createTable('engagement_care_consent')
    .addColumn('consent_id', id, (c) => c.primaryKey())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('holder_consumer_id', id, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('text_version', 'varchar(32)', (c) => c.notNull())
    .addColumn('channel', 'varchar(16)', (c) => c.notNull())
    .addColumn('challenge_id', id)
    .addColumn('device_fingerprint', 'varchar(256)')
    .addColumn('ip', 'varchar(45)')
    .addColumn('requested_at', dt)
    .addColumn('expires_at', dt)
    .addColumn('decided_at', dt)
    .addColumn('granted_at', dt)
    .addColumn('revoked_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('engagement_care_consent_state_ck', sql`state IN ('requested', 'granted', 'refused', 'no_answer', 'revoked')`)
    .addCheckConstraint('engagement_care_consent_channel_ck', sql`channel IN ('app', 'web', 'notice_link', 'counter_otp')`)
    .execute();
  await db.schema
    .createIndex('ix_ecc_biz_holder_created')
    .on('engagement_care_consent')
    .columns(['business_id', 'holder_consumer_id', 'created_at'])
    .execute();
  await db.schema
    .createIndex('ix_ecc_state_expires')
    .on('engagement_care_consent')
    .columns(['state', 'expires_at'])
    .execute();

  await db.schema
    .createTable('engagement_care_consent_link')
    .addColumn('link_id', id, (c) => c.primaryKey())
    .addColumn('consent_id', id, (c) => c.notNull())
    .addColumn('business_id', id, (c) => c.notNull())
    .addColumn('holder_consumer_id', id, (c) => c.notNull())
    .addColumn('token_hash', 'char(64)', (c) => c.notNull().unique())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('used_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db.schema
    .createIndex('ix_eccl_consent')
    .on('engagement_care_consent_link')
    .column('consent_id')
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_care_consent_link').execute();
  await db.schema.dropTable('engagement_care_consent').execute();
  await db.schema.dropTable('engagement_care_settings').execute();
}

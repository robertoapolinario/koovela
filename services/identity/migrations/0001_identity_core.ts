import { sql, type Kysely } from 'kysely';
import { createOutboxTables, dropOutboxTables } from '@koovela/platform-outbox';

/**
 * Núcleo do `koovela_identity` (spec 003, T013; data-model.md §1–4). Espaço de dono único
 * (`identity`, research R1). UUIDv7 em BINARY(16), datas DATETIME(6) UTC. Colunas 🔒 guardam o
 * envelope cifrado (`kv<n>.…`, packages/platform/crypto) e as 🔎 têm o HMAC de busca em BINARY(32).
 * Nenhum código, senha ou token em claro: só HMAC (OTP, convite, refresh) ou argon2id (senha,
 * códigos de recuperação).
 */
export const phase = 'expand';
export const space = 'koovela_identity';
/** Só `INSERT`/`SELECT` para o role do domínio (data-model §4). */
export const appendOnly = ['identity_privileged_action_log', 'identity_inbox'];

const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;
const sealed = 'varchar(1024)';
const id = 'binary(16)';
const hmac = 'binary(32)';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  // DEKs da cifra por campo, cifradas pela KEK (research R9).
  await db.schema
    .createTable('identity_crypto_key')
    .addColumn('version', 'integer', (c) => c.primaryKey())
    .addColumn('wrapped_dek', 'varchar(255)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  // data-model.md `consumer.*`
  await db.schema
    .createTable('identity_consumer')
    .addColumn('consumer_id', id, (c) => c.primaryKey())
    .addColumn('name', sealed, (c) => c.notNull())
    .addColumn('phone', sealed, (c) => c.notNull())
    .addColumn('phone_hmac', hmac, (c) => c.notNull().unique())
    .addColumn('email', sealed)
    .addColumn('email_hmac', hmac)
    .addColumn('email_verified_at', dt)
    .addColumn('cpf', sealed)
    .addColumn('cpf_hmac', hmac, (c) => c.unique())
    .addColumn('birth_date', sealed)
    .addColumn('profile_stage', 'smallint', (c) => c.notNull().defaultTo(1))
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('last_seen_at', dt)
    // Primeiro login pelo app (T093): o evento app_first_seen sai uma vez só.
    .addColumn('app_first_seen_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('identity_consumer_stage_ck', sql`profile_stage IN (1, 2)`)
    .addCheckConstraint('identity_consumer_state_ck', sql`state IN ('pre_registered', 'active', 'deactivated', 'erasure_pending')`)
    .execute();
  await db.schema.createIndex('identity_consumer_email_idx').on('identity_consumer').column('email_hmac').execute();

  // data-model.md `otp_challenge.*` (+ falhas de entrega, para o aviso de suporte da tela)
  await db.schema
    .createTable('identity_otp_challenge')
    .addColumn('challenge_id', id, (c) => c.primaryKey())
    .addColumn('phone_hmac', hmac, (c) => c.notNull())
    // Celular cifrado: para criar a conta na confirmação sem nunca guardar o número em claro.
    .addColumn('phone', sealed, (c) => c.notNull())
    .addColumn('purpose', 'varchar(24)', (c) => c.notNull())
    .addColumn('code_hmac', hmac, (c) => c.notNull())
    .addColumn('attempts', 'smallint', (c) => c.notNull().defaultTo(0))
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('delivery_failures', 'smallint', (c) => c.notNull().defaultTo(0))
    // Nome informado no pedido (cadastro novo), cifrado, até a confirmação.
    .addColumn('pending_name', sealed)
    .addColumn('ip_trunc', 'varchar(45)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('identity_otp_purpose_ck', sql`purpose IN ('login', 'phone_change_old', 'phone_change_new', 'account_deletion')`)
    .addCheckConstraint('identity_otp_state_ck', sql`state IN ('issued', 'verified', 'expired', 'exhausted')`)
    .addCheckConstraint('identity_otp_attempts_ck', sql`attempts BETWEEN 0 AND 5`)
    .execute();
  await db.schema.createIndex('identity_otp_phone_idx').on('identity_otp_challenge').columns(['phone_hmac', 'created_at']).execute();

  // Desafio de segundo fator (login, cadastro do fator e reautenticação; T052, acrescentada na implementação).
  await db.schema
    .createTable('identity_mfa_challenge')
    .addColumn('challenge_id', id, (c) => c.primaryKey())
    // Nulo só no login por passkey sem e-mail (a credencial diz a conta).
    .addColumn('account_id', id)
    .addColumn('purpose', 'varchar(16)', (c) => c.notNull())
    .addColumn('surface', 'varchar(16)', (c) => c.notNull())
    .addColumn('session_id', id)
    .addColumn('webauthn_challenge', 'varchar(128)')
    .addColumn('pending_totp_secret', sealed)
    .addColumn('attempts', 'smallint', (c) => c.notNull().defaultTo(0))
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('used_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('identity_mfa_purpose_ck', sql`purpose IN ('login', 'enroll', 'step_up')`)
    .execute();

  // Tenants suspensos (projeção dos eventos do tenancy): sessão de suporte só leitura (T072; acrescentada).
  await db.schema
    .createTable('identity_suspended_tenant')
    .addColumn('tenant_id', id, (c) => c.primaryKey())
    .addColumn('since', dt, (c) => c.notNull())
    .execute();

  // Confirmação de e-mail por link de uso único, 24 h (T035; acrescentada na implementação).
  await db.schema
    .createTable('identity_email_verification')
    .addColumn('token_hash', sql`BINARY(32)`, (c) => c.primaryKey())
    .addColumn('subject_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('subject_id', id, (c) => c.notNull())
    .addColumn('email_hmac', hmac, (c) => c.notNull())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('used_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addCheckConstraint('identity_email_verif_kind_ck', sql`subject_kind IN ('consumer', 'staff')`)
    .execute();
  await db.schema.createIndex('identity_email_verif_subject_idx').on('identity_email_verification').columns(['subject_kind', 'subject_id']).execute();

  // data-model.md `erasure_request.*`
  await db.schema
    .createTable('identity_erasure_request')
    .addColumn('request_id', id, (c) => c.primaryKey())
    .addColumn('consumer_id', id, (c) => c.notNull().references('identity_consumer.consumer_id'))
    .addColumn('requested_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('channel', 'varchar(8)', (c) => c.notNull())
    .addCheckConstraint('identity_erasure_state_ck', sql`state IN ('registered', 'in_progress', 'done')`)
    .addCheckConstraint('identity_erasure_channel_ck', sql`channel IN ('app', 'web')`)
    .execute();

  // data-model.md `person.*`
  await db.schema
    .createTable('identity_person')
    .addColumn('person_id', id, (c) => c.primaryKey())
    .addColumn('display_name', sealed, (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();

  // data-model.md `staff_account.*`
  await db.schema
    .createTable('identity_staff_account')
    .addColumn('account_id', id, (c) => c.primaryKey())
    .addColumn('person_id', id, (c) => c.notNull().unique().references('identity_person.person_id'))
    .addColumn('email', sealed, (c) => c.notNull())
    .addColumn('email_hmac', hmac, (c) => c.notNull().unique())
    .addColumn('email_verified_at', dt)
    .addColumn('password_hash', 'varchar(255)')
    .addColumn('mfa_totp_secret', sealed)
    .addColumn('mfa_enrolled_at', dt)
    .addColumn('mfa_totp_last_step', 'bigint')
    .addColumn('failed_logins', 'smallint', (c) => c.notNull().defaultTo(0))
    .addColumn('locked_until', dt)
    .addColumn('state', 'varchar(24)', (c) => c.notNull())
    .addColumn('kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('identity_staff_state_ck', sql`state IN ('invited', 'active', 'temporarily_locked', 'deactivated')`)
    .addCheckConstraint('identity_staff_kind_ck', sql`kind IN ('tenant_staff', 'platform_admin')`)
    .execute();

  // data-model.md `webauthn_credential.*`
  await db.schema
    .createTable('identity_webauthn_credential')
    .addColumn('credential_id', 'varbinary(255)', (c) => c.primaryKey())
    .addColumn('account_id', id, (c) => c.notNull().references('identity_staff_account.account_id'))
    .addColumn('public_key', 'varbinary(1024)', (c) => c.notNull())
    .addColumn('sign_count', 'bigint', (c) => c.notNull().defaultTo(0))
    .addColumn('transports', 'json')
    .addColumn('name', 'varchar(64)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('last_used_at', dt)
    .execute();

  // data-model.md `recovery_code.*`
  await db.schema
    .createTable('identity_recovery_code')
    .addColumn('code_id', id, (c) => c.primaryKey())
    .addColumn('account_id', id, (c) => c.notNull().references('identity_staff_account.account_id'))
    .addColumn('code_hash', 'varchar(255)', (c) => c.notNull())
    .addColumn('used_at', dt)
    .execute();

  // data-model.md `tenant_membership.*`
  await db.schema
    .createTable('identity_tenant_membership')
    .addColumn('membership_id', id, (c) => c.primaryKey())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('person_id', id, (c) => c.notNull().references('identity_person.person_id'))
    .addColumn('role', 'varchar(16)', (c) => c.notNull())
    .addColumn('branch_scope', 'json')
    .addColumn('grants', 'json')
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addUniqueConstraint('identity_membership_tenant_person_role_uq', ['tenant_id', 'person_id', 'role'])
    .addCheckConstraint('identity_membership_role_ck', sql`role IN ('owner', 'manager', 'receptionist', 'professional')`)
    .addCheckConstraint('identity_membership_state_ck', sql`state IN ('active', 'removed')`)
    .execute();
  await db.schema.createIndex('identity_membership_person_idx').on('identity_tenant_membership').column('person_id').execute();

  // data-model.md `invitation.*`
  await db.schema
    .createTable('identity_invitation')
    .addColumn('invitation_id', id, (c) => c.primaryKey())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('email', sealed, (c) => c.notNull())
    .addColumn('email_hmac', hmac, (c) => c.notNull())
    .addColumn('role', 'varchar(16)', (c) => c.notNull())
    .addColumn('branch_scope', 'json')
    .addColumn('invited_by', id, (c) => c.notNull())
    .addColumn('token_hash', hmac, (c) => c.notNull().unique())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('accepted_by_person_id', id)
    .addColumn('accepted_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('identity_invitation_role_ck', sql`role IN ('owner', 'manager', 'receptionist', 'professional')`)
    .addCheckConstraint('identity_invitation_state_ck', sql`state IN ('pending', 'accepted', 'expired', 'revoked')`)
    .execute();
  await db.schema.createIndex('identity_invitation_tenant_idx').on('identity_invitation').columns(['tenant_id', 'state']).execute();

  // data-model.md `platform_admin_profile.*`
  await db.schema
    .createTable('identity_platform_admin_profile')
    .addColumn('account_id', id, (c) => c.primaryKey().references('identity_staff_account.account_id'))
    .addColumn('profile', 'varchar(16)', (c) => c.notNull())
    .addColumn('support_level', 'varchar(4)')
    .addColumn('created_by', id, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addCheckConstraint('identity_admin_profile_ck', sql`profile IN ('support', 'finance_ops', 'growth', 'sre')`)
    .addCheckConstraint('identity_admin_level_ck', sql`support_level IS NULL OR (profile = 'support' AND support_level IN ('n1', 'n2'))`)
    .addCheckConstraint('identity_admin_state_ck', sql`state IN ('active', 'deactivated')`)
    .execute();

  // data-model.md `session.*`
  await db.schema
    .createTable('identity_session')
    .addColumn('session_id', id, (c) => c.primaryKey())
    .addColumn('subject_kind', 'varchar(16)', (c) => c.notNull())
    .addColumn('subject_id', id, (c) => c.notNull())
    .addColumn('active_tenant_id', id)
    .addColumn('surface', 'varchar(16)', (c) => c.notNull())
    .addColumn('device_name', 'varchar(64)')
    .addColumn('country', 'char(2)')
    .addColumn('auth_time', dt, (c) => c.notNull())
    .addColumn('mfa_at', dt)
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(now))
    .addColumn('last_used_at', dt, (c) => c.notNull())
    .addColumn('idle_expires_at', dt, (c) => c.notNull())
    .addColumn('revoked_at', dt)
    .addColumn('revoked_reason', 'varchar(32)')
    .addCheckConstraint('identity_session_kind_ck', sql`subject_kind IN ('consumer', 'staff', 'platform_admin', 'support')`)
    .addCheckConstraint('identity_session_surface_ck', sql`surface IN ('consumer_app', 'consumer_web', 'tenant_web', 'pro_app', 'admin_web')`)
    .execute();
  await db.schema.createIndex('identity_session_subject_idx').on('identity_session').columns(['subject_kind', 'subject_id']).execute();

  // data-model.md `refresh_token.*`
  await db.schema
    .createTable('identity_refresh_token')
    .addColumn('token_hash', hmac, (c) => c.primaryKey())
    .addColumn('session_id', id, (c) => c.notNull().references('identity_session.session_id'))
    .addColumn('family_id', id, (c) => c.notNull())
    .addColumn('issued_at', dt, (c) => c.notNull())
    .addColumn('rotated_at', dt)
    .addColumn('replaced_by', hmac)
    .execute();
  await db.schema.createIndex('identity_refresh_session_idx').on('identity_refresh_token').column('session_id').execute();

  // data-model.md `support_session.*`
  await db.schema
    .createTable('identity_support_session')
    .addColumn('support_session_id', id, (c) => c.primaryKey())
    .addColumn('agent_account_id', id, (c) => c.notNull().references('identity_staff_account.account_id'))
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('justification', 'varchar(500)', (c) => c.notNull())
    .addColumn('ticket_ref', 'varchar(64)')
    .addColumn('started_at', dt, (c) => c.notNull())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('ended_at', dt)
    .addColumn('end_reason', 'varchar(24)')
    .addColumn('read_only', 'boolean', (c) => c.notNull().defaultTo(false))
    .addCheckConstraint('identity_support_reason_ck', sql`end_reason IS NULL OR end_reason IN ('expired', 'agent', 'tenant', 'tenant_suspended')`)
    .addCheckConstraint('identity_support_justification_ck', sql`CHAR_LENGTH(justification) >= 20`)
    .execute();
  await db.schema.createIndex('identity_support_tenant_idx').on('identity_support_session').columns(['tenant_id', 'started_at']).execute();

  // data-model.md `privileged_action_log.*` (append-only)
  await db.schema
    .createTable('identity_privileged_action_log')
    .addColumn('action_id', id, (c) => c.primaryKey())
    .addColumn('actor_account_id', id, (c) => c.notNull())
    .addColumn('actor_profile', 'varchar(32)', (c) => c.notNull())
    .addColumn('support_session_id', id)
    .addColumn('action', 'varchar(96)', (c) => c.notNull())
    .addColumn('target_type', 'varchar(32)')
    .addColumn('target_id', 'varchar(64)')
    .addColumn('tenant_id', id)
    .addColumn('justification', 'varchar(500)')
    .addColumn('ip', 'varchar(45)', (c) => c.notNull())
    .addColumn('request_id', 'varchar(64)', (c) => c.notNull())
    .addColumn('occurred_at', dt, (c) => c.notNull())
    .addColumn('result', 'varchar(8)', (c) => c.notNull())
    .addCheckConstraint('identity_pal_result_ck', sql`result IN ('allowed', 'denied')`)
    .execute();
  await db.schema.createIndex('identity_pal_support_idx').on('identity_privileged_action_log').columns(['support_session_id', 'occurred_at']).execute();

  // Outbox e inbox do `identity` (identity_outbox, identity_inbox), conforme a 001.
  await createOutboxTables(db, 'identity');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await dropOutboxTables(db, 'identity');
  for (const t of [
    'identity_privileged_action_log',
    'identity_support_session',
    'identity_refresh_token',
    'identity_session',
    'identity_platform_admin_profile',
    'identity_invitation',
    'identity_tenant_membership',
    'identity_recovery_code',
    'identity_webauthn_credential',
    'identity_staff_account',
    'identity_person',
    'identity_erasure_request',
    'identity_otp_challenge',
    'identity_consumer',
    'identity_crypto_key',
  ]) {
    await db.schema.dropTable(t).ifExists().execute();
  }
}

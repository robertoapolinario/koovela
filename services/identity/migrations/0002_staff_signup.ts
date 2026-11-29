import { sql, type Kysely } from 'kysely';

/**
 * Cadastro de conta de equipe pela própria pessoa (spec 003, correção de 2026-11-29, T098;
 * data-model.md `staff_signup.*`; REQ-IDN-082): pedido pendente até a confirmação do e-mail. A conta
 * (`identity_person` + `identity_staff_account`) só nasce na confirmação.
 */
export const phase = 'expand';
export const space = 'koovela_identity';
export const appendOnly: string[] = [];

const dt = sql`datetime(6)`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('identity_staff_signup')
    .addColumn('signup_id', 'binary(16)', (c) => c.primaryKey())
    .addColumn('email', 'varchar(1024)', (c) => c.notNull())
    .addColumn('email_hmac', 'binary(32)', (c) => c.notNull())
    .addColumn('display_name', 'varchar(1024)', (c) => c.notNull())
    .addColumn('password_hash', 'varchar(255)', (c) => c.notNull())
    .addColumn('token_hash', 'binary(32)', (c) => c.notNull().unique())
    .addColumn('expires_at', dt, (c) => c.notNull())
    .addColumn('state', 'varchar(16)', (c) => c.notNull())
    .addColumn('created_at', dt, (c) => c.notNull().defaultTo(sql`CURRENT_TIMESTAMP(6)`))
    .addColumn('confirmed_at', dt)
    .addCheckConstraint('identity_staff_signup_state_ck', sql`state IN ('pending', 'confirmed', 'expired')`)
    .execute();
  await db.schema.createIndex('identity_staff_signup_email_idx').on('identity_staff_signup').columns(['email_hmac', 'state']).execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('identity_staff_signup').execute();
}

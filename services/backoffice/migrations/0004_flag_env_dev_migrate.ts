import { sql, type Kysely } from 'kysely';

/**
 * Converte as versões de flag gravadas para o ambiente `staging` em `dev` (spec 004, T087; D53). São poucas
 * linhas (uma por mudança de regra); o lote cobre todas com folga.
 */
export const phase = 'migrate';
export const space = 'koovela_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`UPDATE backoffice_feature_flag_version SET environment = 'dev' WHERE environment = 'staging' LIMIT 100000`.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`UPDATE backoffice_feature_flag_version SET environment = 'staging' WHERE environment = 'dev' LIMIT 100000`.execute(db);
}

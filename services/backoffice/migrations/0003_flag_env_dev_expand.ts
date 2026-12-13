import { sql, type Kysely } from 'kysely';

/**
 * Ambiente `dev` no lugar do `staging` (spec 004, T087; D53): retira a CHECK
 * `backoffice_feature_flag_version_env` (`environment IN ('staging','production')`), criada pela 0001, que
 * não se edita. Retirar uma CHECK é instantâneo no MySQL 8.4; recriá-la exigiria `ALGORITHM=COPY`, que o
 * guarda de DDL online não aceita (REQ-TEN-032). O conjunto `dev | production` fica garantido na entrada
 * (`changeBody` em `src/http/flags.ts`) e no tipo `Environment`. A 0004 converte as versões já gravadas.
 */
export const phase = 'expand';
export const space = 'koovela_platform';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE backoffice_feature_flag_version DROP CHECK backoffice_feature_flag_version_env, ALGORITHM=INSTANT`.execute(db);
}

/** Sem volta da CHECK: recriá-la não é DDL online. A coluna continua aceitando os valores antigos. */
export async function down(): Promise<void> {}

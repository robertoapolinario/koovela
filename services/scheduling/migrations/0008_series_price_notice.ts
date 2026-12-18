import { sql, type Kysely } from 'kysely';

/**
 * Aviso de mudança de preço ou política na série (spec 013, T040; REQ-SER-013, SC-006; DF D59).
 * Expand: só colunas novas e anuláveis em `scheduling_series`.
 * - `price_notice_key`: preço e política que geraram o aviso, para não avisar duas vezes a mesma mudança;
 * - `price_notice_at`: quando o aviso saiu. A primeira vez com o preço novo só é criada 48 h depois;
 * - `price_notice_applied_at`: quando a primeira vez com o preço novo foi criada. Até lá, o consumidor
 *   pode encerrar a série sem custo.
 */
export const phase = 'expand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE scheduling_series
      ADD COLUMN price_notice_key VARCHAR(64) NULL,
      ADD COLUMN price_notice_at DATETIME(6) NULL,
      ADD COLUMN price_notice_applied_at DATETIME(6) NULL,
      ALGORITHM=INSTANT
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE scheduling_series
      DROP COLUMN price_notice_applied_at,
      DROP COLUMN price_notice_at,
      DROP COLUMN price_notice_key,
      ALGORITHM=INSTANT
  `.execute(db);
}

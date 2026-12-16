import { type Kysely, sql } from 'kysely';

/**
 * Retira as CHECKs restritivas de `payments_split_part` criadas na 0001 para
 * suportar os domínios da US3 (split):
 * - `payments_split_part_chk_1` (`party`): `business | koovela_take | koovela_booking_fee | koovela_idle_fee | professional`
 *   (origem: `specs/012-pagamentos-split/data-model.md:30`, `spec.md:266,305` — REQ-PAG-041).
 * - `payments_split_part_chk_3` (`status`): `settled | pending_professional`
 *   (origem: `specs/012-pagamentos-split/data-model.md:30`, `spec.md:268`, `tasks.md:128,147` — REQ-PAG-043).
 *
 * Retirar CHECK é ALGORITHM=INSTANT no MySQL 8.4; recriá-las exigiria ALGORITHM=COPY,
 * por isso esta migração é `contract`. A validação dos domínios permitidos fica
 * garantida na aplicação (Zod + tipos de domínio).
 */
export const phase = 'contract' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_split_part
      DROP CHECK payments_split_part_chk_1,
      DROP CHECK payments_split_part_chk_3,
      ALGORITHM=INSTANT
  `.execute(db);
}

/** Fase contract: sem volta das CHECKs antigas (recriá-las não é DDL online). */
export async function down(): Promise<void> {}

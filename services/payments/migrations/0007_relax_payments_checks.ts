import { type Kysely, sql } from 'kysely';

/**
 * Retira as CHECKs restritivas da 0001 para suportar os novos valores de US2/US3
 * (payment.state: unknown/failed/partially_refunded/charged_back, amount_cents >= 0,
 * payment.kind/method, payee.state: payouts_held, refund.origin: expiry,
 * split_part.party/status). Retirar CHECK é ALGORITHM=INSTANT no MySQL 8.4;
 * recriá-las exigiria ALGORITHM=COPY, por isso esta migração é `contract`.
 * A validação dos domínios permitidos fica garantida na aplicação (Zod + tipos de domínio).
 */
export const phase = 'contract' as const;
export const space = 'tenant' as const;

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE payments_payment
      DROP CHECK payments_payment_chk_1,
      DROP CHECK payments_payment_chk_2,
      DROP CHECK payments_payment_chk_3,
      DROP CHECK payments_payment_chk_4,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_refund
      DROP CHECK payments_refund_chk_1,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_payee
      DROP CHECK payments_payee_chk_2,
      ALGORITHM=INSTANT
  `.execute(db);

  await sql`
    ALTER TABLE payments_split_part
      DROP CHECK payments_split_part_chk_1,
      DROP CHECK payments_split_part_chk_3,
      ALGORITHM=INSTANT
  `.execute(db);
}

/** Fase contract: sem volta das CHECKs antigas (recriá-las não é DDL online). */
export async function down(): Promise<void> {}

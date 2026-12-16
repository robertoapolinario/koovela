import { type Kysely, sql } from 'kysely';

/**
 * Retira as CHECKs restritivas da 0001 em `payments_payment`, `payments_refund`
 * e `payments_payee` para suportar os domínios da US2 (checkout, cartões,
 * pagamento tardio, estado desconhecido e antifraude):
 * - `payments_payment_chk_1` (`kind`): `deposit | full | remainder | difference | package | fee | booking_fee`
 *   (origem: `specs/012-pagamentos-split/data-model.md:19`, `spec.md:255-256,271,304` — REQ-PAG-026, REQ-PAG-027, REQ-PAG-046).
 * - `payments_payment_chk_2` (`method`): `pix | card | on_site_cash | on_site_card_terminal | on_site_pix | on_site_other`
 *   (origem: `specs/012-pagamentos-split/data-model.md:22`, `spec.md:249,260` — REQ-PAG-020, REQ-PAG-030).
 * - `payments_payment_chk_3` (`state`): `pending | approved | partially_refunded | refunded | charged_back | expired | failed | unknown`
 *   (origem: `specs/012-pagamentos-split/data-model.md:24`, `spec.md:216,334-335`, `tasks.md:176` — T066).
 * - `payments_payment_chk_4` (`amount_cents > 0`): permite `amount_cents = 0` para serviço gratuito
 *   (origem: `specs/012-pagamentos-split/spec.md:222,340`, `tasks.md:132,144,171` — T021, T023, T028; `amount_cents < 0` bloqueado na validação da aplicação).
 * - `payments_refund_chk_1` (`origin`): `policy | manual | expiry | dispute`
 *   (origem: `specs/012-pagamentos-split/data-model.md:33`, `spec.md:252,306` — REQ-PAG-023).
 * - `payments_payee_chk_2` (`state`): `under_review | active | rejected | blocked | payouts_held`
 *   (origem: `specs/012-pagamentos-split/data-model.md:12`, `tasks.md:177,388` — T067, integração antifraude 021).
 *
 * Retirar CHECK é ALGORITHM=INSTANT no MySQL 8.4; recriá-las exigiria ALGORITHM=COPY,
 * por isso esta migração é `contract`. A validação dos domínios permitidos fica
 * garantida na aplicação (Zod + tipos de domínio).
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
}

/** Fase contract: sem volta das CHECKs antigas (recriá-las não é DDL online). */
export async function down(): Promise<void> {}

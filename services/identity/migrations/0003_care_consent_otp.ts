import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_identity';

/**
 * Retira a CHECK `identity_otp_purpose_ck` para aceitar o propósito `care_consent` (spec 020, pedido no balcão).
 * No MySQL 8.4, `DROP CHECK` é `ALGORITHM=INSTANT`; recriá-la exigiria `ALGORITHM=COPY`, proibido pelo guarda
 * de DDL online (REQ-TEN-032). O conjunto de propósitos fica garantido pelo tipo `OtpPurpose` e validação Zod.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE identity_otp_challenge DROP CHECK identity_otp_purpose_ck, ALGORITHM=INSTANT`.execute(db);
}

/** Sem volta da CHECK: recriá-la não é DDL online. */
export async function down(): Promise<void> {}

import { sql, type Kysely } from 'kysely';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';
import { recordSmsDelivery } from '../metrics.ts';

/**
 * Estado de entrega do SMS do desafio (spec 003, T031/T032; edge case "SMS que não chega"): o
 * webhook do provedor soma `delivery_failures` e alimenta a métrica de taxa de entrega. A consulta
 * responde o mesmo formato para qualquer id (desconhecido = 0), sem revelar se o desafio existe.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function deliveryOf(db: Kysely<IdentityDb>, challengeId: string): Promise<{ delivery_failures: number }> {
  if (!UUID.test(challengeId)) return { delivery_failures: 0 };
  const r = await db.selectFrom('identity_otp_challenge').select('delivery_failures').where('challenge_id', '=', uuidToBin(challengeId)).executeTakeFirst();
  return { delivery_failures: Number(r?.delivery_failures ?? 0) };
}

export async function recordDelivery(db: Kysely<IdentityDb>, ref: string, status: 'delivered' | 'failed'): Promise<void> {
  recordSmsDelivery(status);
  if (status !== 'failed' || !UUID.test(ref)) return;
  await db
    .updateTable('identity_otp_challenge')
    .set({ delivery_failures: sql<number>`delivery_failures + 1` })
    .where('challenge_id', '=', uuidToBin(ref))
    .execute();
}

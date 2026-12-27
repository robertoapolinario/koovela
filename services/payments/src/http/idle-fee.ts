import { TENANT_HEADER } from '@koovela/platform-tenancy';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { appointmentOf } from '../checkout/payment-appointment.ts';
import { MissingFeeConfigError } from '../fees/config.ts';
import { loadActiveFeeConfig } from '../fees/repository.ts';
import { parse, requireService } from './internal.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

export interface IdleFeeRouteOptions {
  readonly platformDb: Db;
  readonly tenantDb: (tenantId: string) => Db;
  readonly serviceToken: () => string | undefined;
  readonly now?: (() => Date) | undefined;
}

const chargedBody = z.strictObject({ appointment_ids: z.array(z.uuid()).min(1).max(500) });

/**
 * Taxa de horário ocioso retida nos pagamentos destes agendamentos. O estorno devolve a parte dela na proporção do
 * valor devolvido; pagamento contestado não conta.
 */
export async function chargedIdleFee(db: Db, appointmentIds: readonly string[]): Promise<bigint> {
  const parts = await db
    .selectFrom('payments_payment as p')
    .innerJoin('payments_split as s', 's.payment_id', 'p.id')
    .innerJoin('payments_split_part as part', 'part.split_id', 's.id')
    .select(['p.id', 'p.appointment_ref', 'p.appointment_id', 'p.amount_cents as paid_cents', 'part.amount_cents as fee_cents'])
    .where((eb) => eb.or([eb('p.appointment_ref', 'in', [...appointmentIds]), eb('p.appointment_id', 'in', [...appointmentIds])]))
    .where('p.state', 'in', ['approved', 'partially_refunded'])
    .where('part.party', '=', 'koovela_idle_fee')
    .execute();
  const own = parts.filter((r) => appointmentIds.includes(appointmentOf(r)));
  if (own.length === 0) return 0n;

  const refunds = await db
    .selectFrom('payments_refund')
    .select(['payment_id', 'amount_cents'])
    .where('payment_id', 'in', own.map((r) => r.id))
    .where('state', '=', 'settled')
    .execute();
  return own.reduce((total, r) => {
    const paid = BigInt(r.paid_cents);
    const refunded = refunds.filter((x) => x.payment_id === r.id).reduce((sum, x) => sum + BigInt(x.amount_cents), 0n);
    return total + (BigInt(r.fee_cents) * (paid - refunded)) / paid;
  }, 0n);
}

/** Taxa de horário ocioso para a 014: o percentual do exemplo (REQ-FIL-034) e o que foi retido, para os resultados da P08 (REQ-FIL-052). */
export function registerIdleFeeRoute(app: FastifyInstance, opts: IdleFeeRouteOptions): void {
  /** `getIdleFee`: nulo enquanto não houver configuração aprovada por duas pessoas (G26). */
  app.get('/v1/internal/payments/idle-fee', async (req) => {
    requireService(req, opts.serviceToken());
    try {
      return { idle_fee_bps: (await loadActiveFeeConfig(opts.platformDb, opts.now?.() ?? new Date())).idleFeeBps };
    } catch (err) {
      if (err instanceof MissingFeeConfigError) return { idle_fee_bps: null };
      throw err;
    }
  });

  /** `getChargedIdleFee`. */
  app.post('/v1/internal/payments/idle-fee/charged', async (req) => {
    requireService(req, opts.serviceToken());
    const tenantId = parse(z.uuid(), req.headers[TENANT_HEADER]);
    const { appointment_ids: ids } = parse(chargedBody, req.body);
    return { charged_cents: Number(await chargedIdleFee(opts.tenantDb(tenantId), ids)) };
  });
}

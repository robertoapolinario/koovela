import { localDayRangeUtc } from '@koovela/domain-time-grid';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { ExpressionBuilder, Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import { chargedIdleFee } from './fee.ts';
import { ownBusiness, type IdleRuleDeps } from './rule.ts';

export interface IdlePeriod {
  /** Primeiro e último dia, AAAA-MM-DD, no fuso de cada filial. */
  readonly from: string;
  readonly to: string;
}

export interface IdleResults extends IdlePeriod {
  readonly sent: number;
  readonly accepted: number;
  readonly completed: number;
  readonly revenue_cents: bigint;
  readonly discount_cents: bigint;
  readonly fee_cents: bigint | null;
}

type Offers = ExpressionBuilder<SchedulingTenantDb, 'scheduling_slot_offer'>;

async function countOffers(tenant: Kysely<SchedulingTenantDb>, branchId: Buffer, where: (eb: Offers) => ReturnType<Offers['and']>): Promise<number> {
  const row = await tenant
    .selectFrom('scheduling_slot_offer')
    .select((eb) => eb.fn.countAll<string | number>().as('n'))
    .where('branch_id', '=', branchId)
    .where('kind', '=', 'idle')
    .where(where)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Resultado das ofertas de horário ocioso no período (T040; REQ-FIL-052): enviadas e aceitas contam no dia em que isso
 * aconteceu; concluídos, receita, descontos e taxa, no dia do atendimento.
 */
export async function idleResults(deps: IdleRuleDeps, tenantId: string, businessId: string, period: IdlePeriod): Promise<IdleResults> {
  const business = await ownBusiness(deps, tenantId, businessId);
  const totals = { sent: 0, accepted: 0, revenue_cents: 0n, discount_cents: 0n };
  const completed: string[] = [];
  for (const branch of business.branches) {
    const branchId = uuidToBin(branch.branch_id);
    const { start } = localDayRangeUtc(period.from, branch.timezone);
    const { end } = localDayRangeUtc(period.to, branch.timezone);
    totals.sent += await countOffers(deps.tenant, branchId, (eb) => eb.and([eb('sent_at', '>=', start), eb('sent_at', '<', end)]));
    // O aceite vem até 15 min depois do envio: o começo folgado só serve para o índice.
    totals.accepted += await countOffers(deps.tenant, branchId, (eb) =>
      eb.and([eb('sent_at', '>=', new Date(start.getTime() - 3_600_000)), eb('sent_at', '<', end), eb('state', '=', 'accepted'), eb('updated_at', '>=', start), eb('updated_at', '<', end)]),
    );
    const done = await deps.tenant
      .selectFrom('scheduling_appointment')
      .select(['appointment_id', 'price_snapshot_cents', 'final_amount_cents', 'idle_discount_cents'])
      .where('branch_id', '=', branchId)
      .where('start_at', '>=', start)
      .where('start_at', '<', end)
      .where('origin', '=', 'idle_offer')
      .where('state', '=', 'CONCLUIDO')
      .execute();
    for (const a of done) {
      completed.push(binToUuid(a.appointment_id));
      totals.revenue_cents += BigInt(a.final_amount_cents ?? a.price_snapshot_cents);
      totals.discount_cents += BigInt(a.idle_discount_cents);
    }
  }
  return { ...period, ...totals, completed: completed.length, fee_cents: await chargedIdleFee(deps.ports, tenantId, completed) };
}

import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { parseFrozen } from './transition.ts';

/** Base de comissão de um serviço do agendamento, no formato que o `quoteCommission` da 007 recebe. */
export interface CommissionItem {
  readonly position: number;
  readonly service_id: string;
  readonly full_price_cents: bigint;
  readonly discount_cents: bigint;
  /** Versão congelada na criação; nula quando a regra é a vigente em `priced_at`. */
  readonly rule_version_id: string | null;
}

export interface CommissionInput {
  readonly items: readonly CommissionItem[];
  readonly settings_version_id: string | null;
  /** Criação do agendamento original: a regra vigente ali é a que vale (REQ-EQP-045). */
  readonly priced_at: string;
}

export interface CommissionAppointmentRow {
  readonly branch_id: Buffer;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: Buffer;
  readonly price_snapshot_cents: bigint | string;
  readonly final_amount_cents: bigint | string | null;
  readonly loyalty_discount_cents: bigint | string;
  readonly campaign_discount_cents: bigint | string;
  /** Desconto do horário ocioso, já fora do preço congelado (spec 014, REQ-FIL-033). */
  readonly idle_discount_cents?: bigint | string | undefined;
  readonly rescheduled_from_id: Buffer | null;
  readonly created_at: Date;
  readonly frozen: unknown;
}

const MAX_RESCHEDULES = 50;

/** Divide `total` na proporção dos pesos, com o resto do arredondamento na última parte (REQ-CAT-034). */
export function allocateProportionally(total: bigint, weights: readonly bigint[]): bigint[] {
  const sum = weights.reduce((acc, w) => acc + w, 0n);
  let left = total;
  return weights.map((weight, i) => {
    const part = i === weights.length - 1 ? left : sum === 0n ? 0n : (total * weight) / sum;
    left -= part;
    return part;
  });
}

/** O remarcado herda preço e versões congeladas, então a data da regra é a do primeiro agendamento. */
async function originalCreatedAt(
  tenant: Kysely<SchedulingTenantDb>,
  row: CommissionAppointmentRow,
): Promise<Date> {
  let createdAt = new Date(row.created_at);
  let previousId = row.rescheduled_from_id;
  for (let i = 0; previousId && i < MAX_RESCHEDULES; i++) {
    const previous = await tenant
      .selectFrom('scheduling_appointment')
      .select(['created_at', 'rescheduled_from_id'])
      .where('appointment_id', '=', previousId)
      .executeTakeFirst();
    if (!previous) break;
    createdAt = new Date(previous.created_at);
    previousId = previous.rescheduled_from_id;
  }
  return createdAt;
}

/**
 * Dados para a 012 calcular a comissão de cada pagamento (T023, REQ-PAG-043, `[D68]`): serviço, etapas do combo
 * com o rateio do desconto da 006 e o desconto de fidelidade ou de campanha. Devolve `null` quando o catálogo não
 * informa as etapas do combo; quem cobra decide o que fazer, e a comissão nunca vira zero em silêncio.
 */
export async function commissionInputFor(
  deps: { readonly tenant: Kysely<SchedulingTenantDb>; readonly ports: SchedulingPorts; readonly tenantId: string },
  row: CommissionAppointmentRow,
): Promise<CommissionInput | null> {
  const frozen = parseFrozen(row.frozen);
  const pricedAt = await originalCreatedAt(deps.tenant, row);
  const amount = BigInt(row.final_amount_cents ?? row.price_snapshot_cents);
  // Fidelidade e campanha não se somam `[D17]`; a gravação garante que só uma é maior que zero.
  const extraDiscount = BigInt(row.loyalty_discount_cents) + BigInt(row.campaign_discount_cents);
  const itemId = binToUuid(row.item_id);

  let steps: { position: number; serviceId: string; price: bigint; comboDiscount: bigint }[];
  if (row.item_kind === 'service') {
    steps = [{ position: 1, serviceId: itemId, price: amount + BigInt(row.idle_discount_cents ?? 0), comboDiscount: 0n }];
  } else {
    const branchId = binToUuid(row.branch_id);
    const plan = await deps.ports.catalog
      .getComboPlan({ tenantId: deps.tenantId, comboId: itemId, branchId, at: pricedAt })
      .catch(() => null);
    if (!plan || plan.steps.length === 0) return null;
    steps = [];
    for (const step of plan.steps) {
      const version = await deps.ports.catalog
        .getServiceVersionAt({ tenantId: deps.tenantId, serviceId: step.service_id, branchId, at: pricedAt })
        .catch(() => null);
      if (!version?.price || !step.discount_share) return null;
      steps.push({
        position: step.position,
        serviceId: step.service_id,
        price: BigInt(version.price.amount_cents),
        comboDiscount: BigInt(step.discount_share.amount_cents),
      });
    }
  }

  const charged = allocateProportionally(
    amount,
    steps.map((s) => (s.price > s.comboDiscount ? s.price - s.comboDiscount : 0n)),
  );
  const discounts = allocateProportionally(extraDiscount < amount ? extraDiscount : amount, charged);

  return {
    items: steps.map((step, i) => {
      const net = charged[i]!;
      const full = step.price > net ? step.price : net;
      return {
        position: step.position,
        service_id: step.serviceId,
        full_price_cents: full,
        discount_cents: full - net + discounts[i]!,
        // Só a regra da primeira etapa é congelada na criação (T009 da 009).
        rule_version_id: i === 0 ? (frozen.commission_rule_version_id ?? null) : null,
      };
    }),
    settings_version_id: frozen.commission_settings_version_id ?? null,
    priced_at: pricedAt.toISOString(),
  };
}

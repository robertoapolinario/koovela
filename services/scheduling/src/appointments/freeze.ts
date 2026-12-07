import { AppError } from '@koovela/platform-errors';
import type { LoyaltyPort, PolicyPort, SchedulingPorts } from '../clients/index.ts';

export type { LoyaltyPort, PolicyPort } from '../clients/index.ts';

/**
 * Congelamento das versões vigentes na criação do agendamento (T009; research R3; REQ-AGE-015):
 * lê pelos contratos de 006 (serviço/combo e preço filial), 007 (override do profissional e comissão),
 * 010 (política, NULL até existir) e 015 (fidelidade, NULL até existir). Nada recalcula depois.
 */
export interface FrozenVersions {
  readonly service_version_id: string | null;
  readonly branch_price_version_id: string | null;
  readonly professional_override_version_id: string | null;
  readonly commission_rule_version_id: string | null;
  readonly commission_settings_version_id: string | null;
  readonly policy_version_id: string | null;
  readonly loyalty_rule_version_id: string | null;
}

export interface FrozenSnapshotResult {
  readonly frozen: FrozenVersions;
  readonly priceSnapshotCents: bigint;
  readonly currency: 'BRL';
  readonly priceKind: 'fixed' | 'from';
  readonly stepVersions: readonly {
    readonly position: number;
    readonly service_id: string;
    readonly service_version_id: string;
  }[];
  readonly professionalDisplayName: string;
}

export async function freezeAppointmentVersions(
  ports: SchedulingPorts & { readonly policy?: PolicyPort | undefined; readonly loyalty?: LoyaltyPort | undefined },
  input: {
    readonly tenantId: string;
    readonly businessId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
    readonly professionalId: string;
    readonly at: Date;
    readonly requirePublicVisibility?: boolean | undefined;
    readonly slug?: string | undefined;
  },
): Promise<FrozenSnapshotResult> {
  let serviceVersionId: string | null = null;
  let branchPriceVersionId: string | null = null;
  let basePriceCents = 0n;
  let priceKind: 'fixed' | 'from' = 'fixed';
  let stepVersions: { position: number; service_id: string; service_version_id: string }[] = [];
  let commissionServiceId = input.itemId;

  if (input.itemKind === 'service') {
    const svc = await ports.catalog.getServiceVersionAt({
      tenantId: input.tenantId,
      serviceId: input.itemId,
      branchId: input.branchId,
      at: input.at,
    });
    if (!svc) throw new AppError('platform.not_found', 404);
    if (input.requirePublicVisibility && svc.visibility === 'internal') {
      throw new AppError('scheduling.branch_not_bookable', 422);
    }
    serviceVersionId = svc.service_version_id;
    branchPriceVersionId = svc.branch_price_version_id ?? null;
    basePriceCents = svc.price ? BigInt(svc.price.amount_cents) : 0n;
    priceKind = svc.price_kind ?? 'fixed';
    stepVersions = [{ position: 1, service_id: svc.service_id, service_version_id: svc.service_version_id }];
  } else {
    const plan = await ports.catalog.getComboPlan({
      tenantId: input.tenantId,
      comboId: input.itemId,
      branchId: input.branchId,
      at: input.at,
    });
    if (!plan) throw new AppError('platform.not_found', 404);
    if (input.requirePublicVisibility && plan.visibility === 'internal') {
      throw new AppError('scheduling.branch_not_bookable', 422);
    }
    serviceVersionId = plan.combo_version_id;
    branchPriceVersionId = null;
    basePriceCents = plan.price ? BigInt(plan.price.amount_cents) : 0n;
    stepVersions = plan.steps.map((s) => ({
      position: s.position,
      service_id: s.service_id,
      service_version_id: s.service_version_id,
    }));
    commissionServiceId = plan.steps[0]?.service_id ?? input.itemId;
  }

  const eligible = await ports.workforce.listEligibleProfessionals({
    tenantId: input.tenantId,
    branchId: input.branchId,
    itemKind: input.itemKind,
    itemId: input.itemId,
  });
  const pro = eligible.find((p) => p.professional_id === input.professionalId);
  const professionalDisplayName = pro?.display_name ?? '';
  const overrideVersionId = pro?.override_version_id ?? null;
  const effectivePriceCents = pro?.price ? BigInt(pro.price.amount_cents) : basePriceCents;

  const quote = ports.workforce.quoteCommission
    ? await ports.workforce
        .quoteCommission({
          tenantId: input.tenantId,
          professionalId: input.professionalId,
          serviceId: commissionServiceId,
          fullPriceCents: effectivePriceCents,
          at: input.at,
        })
        .catch(() => null)
    : null;

  const policy = ports.policy?.getActivePolicyVersion
    ? await ports.policy
        .getActivePolicyVersion({
          tenantId: input.tenantId,
          businessId: input.businessId,
          branchId: input.branchId,
          itemKind: input.itemKind,
          itemId: input.itemId,
          at: input.at,
        })
        .catch(() => null)
    : null;

  const loyalty = ports.loyalty?.getActiveRuleVersion
    ? await ports.loyalty
        .getActiveRuleVersion({
          tenantId: input.tenantId,
          businessId: input.businessId,
          at: input.at,
        })
        .catch(() => null)
    : null;

  return {
    frozen: {
      service_version_id: serviceVersionId,
      branch_price_version_id: branchPriceVersionId,
      professional_override_version_id: overrideVersionId,
      commission_rule_version_id: quote?.rule_version_id ?? null,
      commission_settings_version_id: quote?.settings_version_id ?? null,
      policy_version_id: policy?.policy_version_id ?? null,
      loyalty_rule_version_id: loyalty?.loyalty_rule_version_id ?? null,
    },
    priceSnapshotCents: effectivePriceCents,
    currency: 'BRL',
    priceKind,
    stepVersions,
    professionalDisplayName,
  };
}

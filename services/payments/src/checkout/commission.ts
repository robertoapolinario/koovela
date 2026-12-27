import type { AppointmentPaymentContext } from '../clients/scheduling.ts';
import type { ResolveCheckoutSplitPlanInput } from './split-context.ts';

/**
 * Entrada do split de um pagamento a partir do contexto da 009, igual para o checkout, a cobrança da série e o
 * pedido de pagamento do restante: em todos a comissão é proporcional ao valor cobrado (REQ-PAG-043, `[D68]`).
 */
export function splitPlanInputFor(
  ctx: AppointmentPaymentContext,
  amountCents: bigint,
): ResolveCheckoutSplitPlanInput {
  return {
    businessId: ctx.business_id,
    amountCents,
    totalAmountCents: ctx.amount_cents,
    fullPriceCents: ctx.full_price_cents,
    loyaltyDiscountCents: ctx.loyalty_discount_cents,
    campaignDiscountCents: ctx.campaign_discount_cents,
    professionalId: ctx.professional_id,
    serviceId: ctx.service_id,
    commissionRuleVersionId: ctx.frozen?.commission_rule_version_id,
    commissionSettingsVersionId: ctx.frozen?.commission_settings_version_id,
    commission: ctx.commission,
    isIdleOffer: ctx.origin === 'idle_offer' && !ctx.is_health_vertical,
  };
}

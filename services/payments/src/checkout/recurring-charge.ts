import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely } from 'kysely';
import type { SchedulingPort } from '../clients/scheduling.ts';
import { healthLookup, type TenancyVerticalPort } from '../clients/tenancy.ts';
import { commissionQuoteLookup, type WorkforceCommissionPort } from '../clients/workforce.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import { IdempotencyConflictError } from '../webhooks/receiver.ts';
import { getUsableSavedCard } from './cards.ts';
import { payAppointment, type PayAppointmentResult } from './checkout.ts';
import { resolveCheckoutSplitPlan } from './split-context.ts';
import type { PspCircuitBreaker } from './unknown-state.ts';

/** Ator de sistema na auditoria, o mesmo id usado pela identidade (003). */
const SYSTEM_ACTOR = '00000000-0000-5000-8000-000000000001';

export interface RecurringChargeDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: (tenantId: string) => Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly scheduling: SchedulingPort;
  readonly tenancy?: TenancyVerticalPort | undefined;
  readonly workforceCommission?: WorkforceCommissionPort | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
}

export interface RecurringChargeInput {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly savedCardId: string;
  readonly seriesId: string;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

/** Chave única por ocorrência: garante uma só tentativa automática, qualquer que seja o número de chamadas. */
export const recurringChargeKey = (appointmentId: string): string => `${appointmentId}:recurring-charge`;

/**
 * Cobra o sinal de uma ocorrência de série no cartão com consentimento recorrente, sem o consumidor presente
 * (REQ-PAG-024, REQ-SER-003; contrato aprovado em 2026-12-26). Valor e dono vêm da 009, como no checkout, e a
 * cobrança usa o mesmo split e o mesmo livro financeiro.
 */
export async function chargeRecurringOccurrence(
  deps: RecurringChargeDeps,
  input: RecurringChargeInput,
): Promise<PayAppointmentResult> {
  const ctx = await deps.scheduling.getPaymentContext(input.tenantId, input.appointmentId);
  if (!ctx) throw new AppError('payments.not_found', 404);
  if (ctx.state !== 'PENDENTE_PAGAMENTO') throw new AppError('payments.appointment_not_payable', 409);

  const tenantDb = deps.tenantDb(input.tenantId);
  const splitPlan = await resolveCheckoutSplitPlan(
    {
      tenantDb,
      platformDb: deps.platformDb,
      isHealthBusiness: healthLookup(deps.tenancy, input.tenantId),
      quoteCommission: commissionQuoteLookup(deps.workforceCommission, input.tenantId),
    },
    {
      businessId: ctx.business_id,
      amountCents: ctx.amount_due_cents,
      totalAmountCents: ctx.amount_cents,
      ...(ctx.full_price_cents !== undefined ? { fullPriceCents: ctx.full_price_cents } : {}),
      ...(ctx.loyalty_discount_cents !== undefined ? { loyaltyDiscountCents: ctx.loyalty_discount_cents } : {}),
      ...(ctx.campaign_discount_cents !== undefined ? { campaignDiscountCents: ctx.campaign_discount_cents } : {}),
      ...(ctx.professional_id !== undefined ? { professionalId: ctx.professional_id } : {}),
      ...(ctx.service_id !== undefined ? { serviceId: ctx.service_id } : {}),
      ...(ctx.frozen?.commission_rule_version_id !== undefined
        ? { commissionRuleVersionId: ctx.frozen.commission_rule_version_id }
        : {}),
      ...(ctx.frozen?.commission_settings_version_id !== undefined
        ? { commissionSettingsVersionId: ctx.frozen.commission_settings_version_id }
        : {}),
    },
  );

  let result: PayAppointmentResult;
  try {
    result = await payAppointment(
      {
        tenantDb,
        platformDb: deps.platformDb,
        provider: deps.provider,
        ...(deps.circuitBreaker ? { circuitBreaker: deps.circuitBreaker } : {}),
        buildAndPersistSplit,
        getUsableSavedCard,
      },
      {
        tenantId: input.tenantId,
        appointmentId: input.appointmentId,
        businessId: ctx.business_id,
        branchId: ctx.branch_id,
        consumerId: ctx.consumer_id,
        idempotencyKey: recurringChargeKey(input.appointmentId),
        amountCents: ctx.amount_due_cents,
        kind: ctx.charge_kind,
        method: 'card',
        savedCardId: input.savedCardId,
        merchantInitiated: true,
        ...(splitPlan ? { splits: splitPlan.pspSplits, splitInput: splitPlan.splitInput } : {}),
        correlationId: input.correlationId,
      },
    );
  } catch (err) {
    // A ocorrência já teve a tentativa automática com outro cartão ou valor: não há segunda.
    if (err instanceof IdempotencyConflictError) throw new AppError('payments.idempotency_conflict', 409);
    throw err;
  }

  if (!result.replayed) {
    await record(tenantDb as never, 'payments', {
      category: 'financial',
      action: 'internal.payments.recurring_charge.create',
      result: 'allowed',
      actor: { id: SYSTEM_ACTOR, profile: 'system' },
      target: { type: 'payments_payment', id: result.payment_id },
      justification: `Cobrança automática da série ${input.seriesId} (${result.state})`,
      ip: input.ip,
      requestId: input.requestId,
      correlationId: input.correlationId,
    });
  }
  return result;
}

import { computeComboStepSplits, computeSplit, SplitExceedsNetError } from '@koovela/domain-split';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import type { SplitRule } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import { MissingFeeConfigError } from '../fees/config.ts';
import { isMysqlMissingTableError, loadActiveFeeConfig } from '../fees/repository.ts';
import { extractMoneyCents } from '../ledger/persist.ts';
import { payeeOwnerIs } from '../payees/payees.ts';
import type { AppointmentCommissionInput } from '../clients/scheduling.ts';
import type { CommissionQuoteInput, CommissionQuoteResult } from '../clients/workforce.ts';
import type { Money } from '@koovela/platform-money';
import type { CommissionStep } from '../split/build.ts';

/**
 * Matches Worker A's `BuildSplitInput` contract in SCOPE.md.
 */
export interface SplitContextInput {
  readonly feeConfigVersionId: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: Money;
  readonly idleFeeBps?: number;
  readonly professionalId?: string | null;
  readonly professionalHasActivePayee?: boolean;
  readonly commissionCents?: Money;
  readonly commissionRuleVersionId?: string | null;
  /** `commissionCents` aberta por etapa: uma parte do split por etapa, com a regra dela. */
  readonly commissionSteps?: readonly CommissionStep[];
  readonly isHealthVertical?: boolean;
  readonly businessPayeeId: string;
  readonly professionalPayeeId?: string | null;
}

const DEFAULT_KOOVELA_RECIPIENT_REF = 'koovela_platform';

interface SerializedCommissionStep {
  readonly stepIndex: number;
  readonly servicePriceCents: string;
  readonly discountShareCents: string;
  readonly commissionCents: string;
  readonly commissionRuleVersionId: string;
}

interface SerializedSplitContext {
  readonly feeConfigVersionId: string;
  readonly takeRateBps: number;
  readonly bookingFeeCents: string;
  readonly idleFeeBps?: number | undefined;
  readonly professionalId?: string | null | undefined;
  readonly professionalHasActivePayee?: boolean | undefined;
  readonly commissionCents?: string | undefined;
  readonly commissionRuleVersionId?: string | null | undefined;
  readonly commissionSteps?: readonly SerializedCommissionStep[] | undefined;
  readonly isHealthVertical?: boolean | undefined;
  readonly businessPayeeId: string;
  readonly professionalPayeeId?: string | null | undefined;
}

export interface CheckoutSplitPlan {
  readonly feeConfigVersionId: string;
  readonly pspSplits: readonly SplitRule[];
  readonly splitInput: SplitContextInput;
}

export interface ResolveCheckoutSplitPlanDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly koovelaRecipientRef?: string | undefined;
  /** Vertical do negócio (005): em saúde a Koovela fica só com a taxa de agendamento (REQ-PAG-046). */
  readonly isHealthBusiness?: ((businessId: string) => Promise<boolean>) | undefined;
  /** Cotação real de comissão no domínio 007 (T023 / D17 / D68). */
  readonly quoteCommission?: ((input: Omit<CommissionQuoteInput, 'tenantId'>) => Promise<CommissionQuoteResult | null>) | undefined;
}

export interface ResolveCheckoutSplitPlanInput {
  readonly businessId: string;
  readonly amountCents: bigint;
  /** Valor total do agendamento (após desconto), para proporcionalizar a comissão no sinal (D68). */
  readonly totalAmountCents?: bigint | undefined;
  /** Preço cheio antes de desconto (base da D17). */
  readonly fullPriceCents?: bigint | undefined;
  /** Desconto de fidelidade (mutuamente exclusivo com campanha, D17). */
  readonly loyaltyDiscountCents?: bigint | undefined;
  /** Desconto de campanha (mutuamente exclusivo com fidelidade, D17). */
  readonly campaignDiscountCents?: bigint | undefined;
  readonly professionalId?: string | null | undefined;
  readonly serviceId?: string | null | undefined;
  readonly commissionRuleVersionId?: string | null | undefined;
  readonly commissionSettingsVersionId?: string | null | undefined;
  /** Serviço ou etapas do combo informados pela 009; quando presente, vale no lugar de `serviceId`. */
  readonly commission?: AppointmentCommissionInput | null | undefined;
  /** Reserva feita por uma oferta de horário ocioso (014): soma a taxa em vigor, menos em saúde (REQ-FIL-050, D61). */
  readonly isIdleOffer?: boolean | undefined;
  readonly now?: Date | undefined;
}

export function serializeSplitContext(ctx: SplitContextInput): string {
  const payload: SerializedSplitContext = {
    feeConfigVersionId: ctx.feeConfigVersionId,
    takeRateBps: ctx.takeRateBps,
    bookingFeeCents: extractMoneyCents(ctx.bookingFeeCents).toString(),
    ...(ctx.idleFeeBps !== undefined ? { idleFeeBps: ctx.idleFeeBps } : {}),
    ...(ctx.professionalId !== undefined ? { professionalId: ctx.professionalId } : {}),
    ...(ctx.professionalHasActivePayee !== undefined
      ? { professionalHasActivePayee: ctx.professionalHasActivePayee }
      : {}),
    ...(ctx.commissionCents !== undefined
      ? { commissionCents: extractMoneyCents(ctx.commissionCents).toString() }
      : {}),
    ...(ctx.commissionRuleVersionId !== undefined
      ? { commissionRuleVersionId: ctx.commissionRuleVersionId }
      : {}),
    ...(ctx.commissionSteps
      ? {
          commissionSteps: ctx.commissionSteps.map((step) => ({
            stepIndex: step.stepIndex,
            servicePriceCents: step.servicePriceCents.toString(),
            discountShareCents: step.discountShareCents.toString(),
            commissionCents: step.commissionCents.toString(),
            commissionRuleVersionId: step.commissionRuleVersionId,
          })),
        }
      : {}),
    ...(ctx.isHealthVertical !== undefined ? { isHealthVertical: ctx.isHealthVertical } : {}),
    businessPayeeId: ctx.businessPayeeId,
    ...(ctx.professionalPayeeId !== undefined
      ? { professionalPayeeId: ctx.professionalPayeeId }
      : {}),
  };
  return JSON.stringify(payload);
}

export function deserializeSplitContext(raw: unknown): SplitContextInput {
  const parsed = (
    typeof raw === 'string' ? JSON.parse(raw) : raw
  ) as Partial<SerializedSplitContext>;

  if (
    !parsed ||
    typeof parsed.feeConfigVersionId !== 'string' ||
    typeof parsed.takeRateBps !== 'number' ||
    typeof parsed.bookingFeeCents !== 'string' ||
    typeof parsed.businessPayeeId !== 'string'
  ) {
    throw new Error('Invalid persisted payment split context');
  }

  return {
    feeConfigVersionId: parsed.feeConfigVersionId,
    takeRateBps: parsed.takeRateBps,
    bookingFeeCents: money(BigInt(parsed.bookingFeeCents)),
    ...(parsed.idleFeeBps !== undefined ? { idleFeeBps: parsed.idleFeeBps } : {}),
    ...(parsed.professionalId !== undefined ? { professionalId: parsed.professionalId } : {}),
    ...(parsed.professionalHasActivePayee !== undefined
      ? { professionalHasActivePayee: parsed.professionalHasActivePayee }
      : {}),
    ...(parsed.commissionCents !== undefined
      ? { commissionCents: money(BigInt(parsed.commissionCents)) }
      : {}),
    ...(parsed.commissionRuleVersionId !== undefined
      ? { commissionRuleVersionId: parsed.commissionRuleVersionId }
      : {}),
    ...(parsed.commissionSteps
      ? {
          commissionSteps: parsed.commissionSteps.map((step) => ({
            stepIndex: step.stepIndex,
            servicePriceCents: BigInt(step.servicePriceCents),
            discountShareCents: BigInt(step.discountShareCents),
            commissionCents: BigInt(step.commissionCents),
            commissionRuleVersionId: step.commissionRuleVersionId,
          })),
        }
      : {}),
    ...(parsed.isHealthVertical !== undefined ? { isHealthVertical: parsed.isHealthVertical } : {}),
    businessPayeeId: parsed.businessPayeeId,
    ...(parsed.professionalPayeeId !== undefined
      ? { professionalPayeeId: parsed.professionalPayeeId }
      : {}),
  };
}

/**
 * Persists the frozen split context alongside a payment so async approvals (Pix webhooks or
 * unknown-state reconciliation) can compute and store the final split with the actual PSP fee.
 */
export async function savePaymentSplitContext(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbOrTrx: Kysely<any> | Transaction<any>,
  paymentId: string,
  splitInput: SplitContextInput,
): Promise<void> {
  const contextJson = serializeSplitContext(splitInput);
  try {
    await dbOrTrx
      .insertInto('payments_payment_split_context')
      .ignore()
      .values({
        payment_id: paymentId,
        context_json: contextJson,
      })
      .execute();
  } catch (err) {
    if (isMysqlMissingTableError(err)) {
      return;
    }
    throw err;
  }
}

/**
 * Loads the frozen split context persisted at checkout time for a payment, if present.
 */
export async function loadPaymentSplitContext(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbOrTrx: Kysely<any> | Transaction<any>,
  paymentId: string,
): Promise<SplitContextInput | undefined> {
  try {
    const row = await dbOrTrx
      .selectFrom('payments_payment_split_context')
      .select(['context_json'])
      .where('payment_id', '=', paymentId)
      .executeTakeFirst();
    if (!row || row.context_json === null || row.context_json === undefined) {
      return undefined;
    }
    return deserializeSplitContext(row.context_json);
  } catch (err) {
    if (isMysqlMissingTableError(err)) {
      return undefined;
    }
    throw err;
  }
}

/**
 * Resolves the PSP split rules and frozen split context for an online checkout using the active
 * dual-approved fee config from `koovela_platform.payments_fee_config_version` (T013/T023/T028/T029).
 *
 * - If `payments_fee_config_version` does not exist in `platformDb` (legacy tests without `0003`), returns `null`.
 * - If the table exists but has no active dual-approved version, throws `503 payments.fee_config_missing` (no hardcoded defaults, REQ-PAG-044).
 */
export async function resolveCheckoutSplitPlan(
  deps: ResolveCheckoutSplitPlanDeps,
  input: ResolveCheckoutSplitPlanInput,
): Promise<CheckoutSplitPlan | null> {
  if (input.amountCents <= 0n) {
    return null;
  }

  const now = input.now ?? new Date();
  let activeFee;
  try {
    activeFee = await loadActiveFeeConfig(deps.platformDb, now);
  } catch (err) {
    if (isMysqlMissingTableError(err)) {
      return null;
    }
    if (err instanceof MissingFeeConfigError) {
      throw new AppError('payments.fee_config_missing', 503);
    }
    throw err;
  }

  const payeeRow = await deps.tenantDb
    .selectFrom('payments_payee')
    .select(['id', 'psp_recipient_ref', 'state'])
    .where('level', '=', 'business')
    .where(payeeOwnerIs(input.businessId))
    .where('state', 'in', ['active', 'payouts_held'])
    .orderBy('created_at', 'desc')
    .limit(1)
    .executeTakeFirst();

  if (!payeeRow) {
    // Let payAppointment's payee gate fail with 422 payments.online_not_allowed.
    return null;
  }

  const businessPayeeId = String(payeeRow.id);
  const businessPspRecipientRef = String(payeeRow.psp_recipient_ref);
  const koovelaRecipientRef =
    deps.koovelaRecipientRef ??
    (process.env.PSP_KOOVELA_RECIPIENT_REF?.trim() || DEFAULT_KOOVELA_RECIPIENT_REF);

  const isHealthVertical = await deps.isHealthBusiness?.(input.businessId);
  const idleFeeBps = input.isIdleOffer && !isHealthVertical ? activeFee.idleFeeBps : 0;

  const loyaltyDiscountCents = input.loyaltyDiscountCents ?? 0n;
  const campaignDiscountCents = input.campaignDiscountCents ?? 0n;
  if (loyaltyDiscountCents < 0n || campaignDiscountCents < 0n) {
    throw new AppError('platform.validation', 422);
  }
  if (loyaltyDiscountCents > 0n && campaignDiscountCents > 0n) {
    throw new AppError('payments.mutually_exclusive_discount', 422);
  }

  let commissionCents = 0n;
  let commissionRuleVersionId: string | null | undefined;
  let professionalPayeeId: string | null = null;
  let professionalPspRecipientRef: string | null = null;
  let professionalHasActivePayee = false;
  const professionalId = input.professionalId ?? null;

  const commissionSteps: CommissionStep[] = [];
  if (!isHealthVertical && professionalId && input.serviceId && deps.quoteCommission) {
    if (input.commission === null) throw new AppError('platform.dependency_unavailable', 503);
    const discountCents = loyaltyDiscountCents > 0n ? loyaltyDiscountCents : campaignDiscountCents;
    const totalForProportion = input.totalAmountCents ?? input.amountCents;
    const items = input.commission?.items ?? [
      {
        position: 1,
        service_id: input.serviceId,
        full_price_cents: input.fullPriceCents ?? totalForProportion + discountCents,
        discount_cents: discountCents,
        rule_version_id: input.commissionRuleVersionId,
      },
    ];

    for (const item of items) {
      const quote = await deps.quoteCommission({
        professionalId,
        serviceId: item.service_id,
        fullPriceCents: item.full_price_cents,
        discountCents: item.discount_cents,
        ruleVersionId: item.rule_version_id,
        settingsVersionId: input.commissionSettingsVersionId,
        // Sem versão congelada, vale a regra da criação do agendamento (REQ-EQP-045).
        at: input.commission ? new Date(input.commission.priced_at) : now,
      });
      if (!quote) continue;
      // D68: em sinal online + restante no local, a comissão entra proporcional em cada pagamento (divisão inteira em bigint).
      const stepCents =
        totalForProportion > 0n && input.amountCents < totalForProportion
          ? (quote.commissionCents * input.amountCents) / totalForProportion
          : quote.commissionCents;
      if (stepCents <= 0n) continue;
      commissionCents += stepCents;
      commissionRuleVersionId ??= quote.ruleVersionId;
      commissionSteps.push({
        stepIndex: item.position,
        servicePriceCents: item.full_price_cents,
        discountShareCents: item.discount_cents,
        commissionCents: stepCents,
        commissionRuleVersionId: quote.ruleVersionId,
      });
    }

    if (commissionCents > 0n) {
      const proPayeeRow = await deps.tenantDb
        .selectFrom('payments_payee')
        .select(['id', 'psp_recipient_ref', 'state'])
        .where('level', '=', 'professional')
        .where(payeeOwnerIs(professionalId))
        .where('state', 'in', ['active', 'payouts_held'])
        .orderBy('created_at', 'desc')
        .limit(1)
        .executeTakeFirst();
      if (proPayeeRow) {
        professionalPayeeId = String(proPayeeRow.id);
        professionalPspRecipientRef = String(proPayeeRow.psp_recipient_ref);
        professionalHasActivePayee = true;
      }
    }
  }

  let computed;
  try {
    const base = {
      grossCents: input.amountCents,
      pspFeeCents: 0n,
      takeRateBps: activeFee.takeRateBps,
      bookingFeeCents: activeFee.bookingFeeCents.cents,
      idleFeeBps,
      isHealthVertical,
      businessPayeeId,
    };
    computed =
      commissionSteps.length > 0 && professionalId
        ? computeComboStepSplits({
            ...base,
            steps: commissionSteps.map((step) => ({
              ...step,
              professionalId,
              professionalPayeeId,
              professionalHasActivePayee,
            })),
          })
        : computeSplit(base);
  } catch (err) {
    if (err instanceof SplitExceedsNetError) {
      throw new AppError('payments.split_exceeds_net', 422);
    }
    throw err;
  }

  let koovelaTotalCents = 0n;
  let businessTotalCents = 0n;
  let professionalTotalCents = 0n;
  for (const part of computed.parts) {
    if (
      part.party === 'koovela_take' ||
      part.party === 'koovela_booking_fee' ||
      part.party === 'koovela_idle_fee'
    ) {
      koovelaTotalCents += part.amountCents;
    } else if (part.party === 'professional') {
      if (part.status === 'settled' && professionalPspRecipientRef) {
        professionalTotalCents += part.amountCents;
      } else {
        // Sem recebedor ativo do profissional, a parte fica pendente junto ao recebedor do negócio.
        businessTotalCents += part.amountCents;
      }
    } else if (part.party === 'business') {
      businessTotalCents += part.amountCents;
    }
  }

  const pspSplits: SplitRule[] = [];
  if (koovelaTotalCents > 0n) {
    pspSplits.push({
      pspRecipientRef: koovelaRecipientRef,
      amountCents: money(koovelaTotalCents),
    });
  }
  if (professionalTotalCents > 0n && professionalPspRecipientRef) {
    pspSplits.push({
      pspRecipientRef: professionalPspRecipientRef,
      amountCents: money(professionalTotalCents),
    });
  }
  if (businessTotalCents > 0n) {
    pspSplits.push({
      pspRecipientRef: businessPspRecipientRef,
      amountCents: money(businessTotalCents),
    });
  }

  const pspSum = pspSplits.reduce((acc, s) => acc + s.amountCents.cents, 0n);
  if (pspSum !== input.amountCents) {
    throw new Error(`PSP split sum (${pspSum}) does not equal gross amount (${input.amountCents})`);
  }

  const splitInput: SplitContextInput = {
    feeConfigVersionId: activeFee.id,
    takeRateBps: activeFee.takeRateBps,
    bookingFeeCents: activeFee.bookingFeeCents,
    idleFeeBps,
    ...(professionalId ? { professionalId, professionalHasActivePayee } : {}),
    ...(commissionCents > 0n ? { commissionCents: money(commissionCents), commissionSteps } : {}),
    ...(commissionRuleVersionId !== undefined ? { commissionRuleVersionId } : {}),
    ...(professionalPayeeId ? { professionalPayeeId } : {}),
    ...(isHealthVertical !== undefined ? { isHealthVertical } : {}),
    businessPayeeId,
  };

  return {
    feeConfigVersionId: activeFee.id,
    pspSplits,
    splitInput,
  };
}

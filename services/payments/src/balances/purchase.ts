import { createHash } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import type { PaymentProvider } from '@koovela/platform-payments';
import type { Kysely, Transaction } from 'kysely';
import {
  payAppointment,
  type PayAppointmentResult,
} from '../checkout/checkout.ts';
import type {
  BuildSplitContractInput,
  BuildSplitContractResult,
} from '../checkout/on-approved.ts';
import { resolveCheckoutSplitPlan } from '../checkout/split-context.ts';
import type { CatalogPackagePort } from '../clients/catalog.ts';
import { healthLookup, type TenancyVerticalPort } from '../clients/tenancy.ts';
import { buildAndPersistSplit } from '../split/build.ts';
import type { PspCircuitBreaker } from '../checkout/unknown-state.ts';
import { creditPackageForPayment } from './credit-on-payment.ts';

export { creditPackageForPayment, type CreditPackageForPaymentInput } from './credit-on-payment.ts';

export interface BuyPackageDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tenantDb: Kysely<any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly provider: PaymentProvider;
  readonly catalog: CatalogPackagePort;
  /** Vertical do negócio na 005 (REQ-PAG-046). */
  readonly tenancy?: TenancyVerticalPort | undefined;
  readonly circuitBreaker?: PspCircuitBreaker | undefined;
  readonly isPaymentsEnabled?: (() => Promise<boolean> | boolean) | undefined;
  readonly isCheckoutKillActive?: (() => Promise<boolean> | boolean) | undefined;
  readonly buildAndPersistSplit?: (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    trx: Transaction<any>,
    input: BuildSplitContractInput,
  ) => Promise<BuildSplitContractResult>;
}

export interface BuyPackageInput {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly packageId: string;
  readonly branchId?: string | undefined;
  readonly idempotencyKey: string;
  readonly method: 'pix' | 'card';
  readonly cardToken?: string | undefined;
  readonly savedCardId?: string | undefined;
  readonly saveCard?: boolean | undefined;
  readonly consentFeeOnSavedCard?: boolean | undefined;
  readonly deviceHash?: string | null | undefined;
  readonly ipHash?: string | null | undefined;
  readonly correlationId: string;
  readonly now?: Date | undefined;
}

export interface BuyPackageResult extends PayAppointmentResult {
  readonly credited_account_id?: string | null | undefined;
}

function deterministicPurchaseRef(tenantId: string, idempotencyKey: string): string {
  const hash = createHash('sha256')
    .update(`koovela:package-purchase:${tenantId}:${idempotencyKey}`)
    .digest('hex');
  const timeHi = `4${hash.slice(13, 16)}`;
  const clockSeq = `${((parseInt(hash[16]!, 16) & 0x3) | 0x8).toString(16)}${hash.slice(17, 20)}`;
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${timeHi}-${clockSeq}-${hash.slice(20, 32)}`;
}

/**
 * Compra online de pacote de sessões (spec 012 US8, T056/T078; REQ-PAG-060/062):
 * - busca e congela a versão vigente do pacote no catálogo (inativo ou `on_site_only` → 404);
 * - resolve o split com a versão aprovada das taxas da Koovela (fail-closed `503 payments.fee_config_missing`);
 * - cobra via `payAppointment` com `kind = 'package'` e `purchaseRef` determinístico por `Idempotency-Key`;
 * - grava `payments_package_purchase` com a versão congelada;
 * - se aprovado síncrono (cartão ou valor zero), credita imediatamente o saldo (idempotente via `ux_balance_purchase`).
 */
export async function buyPackage(
  deps: BuyPackageDeps,
  input: BuyPackageInput,
): Promise<BuyPackageResult> {
  const now = input.now ?? new Date();
  const pkg = await deps.catalog.getPackageForPurchase(input.tenantId, input.packageId);
  if (!pkg || !pkg.active) {
    throw new AppError('payments.not_found', 404);
  }
  if (!pkg.business_id || pkg.business_id.trim().length === 0) {
    throw new AppError('platform.dependency_unavailable', 503);
  }
  if (!Number.isInteger(pkg.sessions) || pkg.sessions < 1) {
    throw new AppError('payments.balance_invalid', 422);
  }

  const scopeBranchId =
    pkg.scope === 'all_branches'
      ? null
      : pkg.scope === 'purchase_branch'
        ? (input.branchId ?? pkg.scope_branch_id ?? null)
        : pkg.scope_branch_id;
  if (pkg.scope === 'purchase_branch' && !scopeBranchId) {
    throw new AppError('platform.validation_failed', 422);
  }

  const splitPlan = await resolveCheckoutSplitPlan(
    {
      tenantDb: deps.tenantDb,
      platformDb: deps.platformDb,
      isHealthBusiness: healthLookup(deps.tenancy, input.tenantId),
    },
    { businessId: pkg.business_id, amountCents: pkg.price_cents, now },
  );

  const purchaseRef = deterministicPurchaseRef(input.tenantId, input.idempotencyKey);
  const frozenName = (pkg.name ?? '').trim().slice(0, 160);
  if (frozenName.length === 0) {
    throw new AppError('platform.dependency_unavailable', 503);
  }
  const validityDays = pkg.validity_days !== null && pkg.validity_days !== undefined ? pkg.validity_days : null;

  const result = await payAppointment(
    {
      tenantDb: deps.tenantDb,
      platformDb: deps.platformDb,
      provider: deps.provider,
      ...(deps.circuitBreaker ? { circuitBreaker: deps.circuitBreaker } : {}),
      ...(deps.isPaymentsEnabled ? { isPaymentsEnabled: deps.isPaymentsEnabled } : {}),
      ...(deps.isCheckoutKillActive ? { isCheckoutKillActive: deps.isCheckoutKillActive } : {}),
      buildAndPersistSplit: deps.buildAndPersistSplit ?? buildAndPersistSplit,
      onPaymentPersisted: async (dbOrTrx, paymentId) => {
        await dbOrTrx
          .insertInto('payments_package_purchase')
          .ignore()
          .values({
            payment_id: paymentId,
            consumer_id: input.consumerId,
            business_id: pkg.business_id,
            package_id: pkg.package_id,
            package_version_id: pkg.package_version_id,
            package_name: frozenName,
            sessions: pkg.sessions,
            scope_branch_id: scopeBranchId,
            validity_days: validityDays,
            credited_account_id: null,
            created_at: now,
          })
          .execute();
      },
    },
    {
      tenantId: input.tenantId,
      appointmentId: purchaseRef,
      businessId: pkg.business_id,
      ...(scopeBranchId ?? input.branchId ? { branchId: (scopeBranchId ?? input.branchId) as string } : {}),
      consumerId: input.consumerId,
      idempotencyKey: input.idempotencyKey,
      amountCents: pkg.price_cents,
      kind: 'package',
      method: input.method,
      ...(input.cardToken !== undefined ? { cardToken: input.cardToken } : {}),
      ...(input.savedCardId !== undefined ? { savedCardId: input.savedCardId } : {}),
      ...(input.saveCard !== undefined ? { saveCard: input.saveCard } : {}),
      ...(input.consentFeeOnSavedCard !== undefined ? { consentFeeOnSavedCard: input.consentFeeOnSavedCard } : {}),
      onSiteFallbackAllowed: false,
      deviceHash: input.deviceHash ?? null,
      ipHash: input.ipHash ?? null,
      ...(splitPlan ? { splits: splitPlan.pspSplits, splitInput: splitPlan.splitInput } : {}),
      correlationId: input.correlationId,
      now,
    },
  );

  let creditedAccountId: string | null = null;
  let effectiveState = result.state;
  if (effectiveState === 'pending') {
    const persisted = await deps.tenantDb
      .selectFrom('payments_payment')
      .select('state')
      .where('id', '=', result.payment_id)
      .executeTakeFirst();
    if (persisted?.state === 'approved') {
      effectiveState = 'approved';
    }
  }

  if (effectiveState === 'approved') {
    const credited = await creditPackageForPayment(deps.tenantDb, {
      tenantId: input.tenantId,
      paymentId: result.payment_id,
      now,
      correlationId: input.correlationId,
    });
    creditedAccountId = credited?.account_id ?? null;
  }

  return {
    ...result,
    state: effectiveState,
    ...(creditedAccountId !== null ? { credited_account_id: creditedAccountId } : {}),
  };
}

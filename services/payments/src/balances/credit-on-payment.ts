import type { Kysely, Transaction } from 'kysely';
import { creditPackage, type BalanceState } from './ledger.ts';

const DAY_MS = 86_400_000;

interface PackagePurchaseRow {
  readonly payment_id: string;
  readonly consumer_id: string;
  readonly business_id: string;
  readonly package_id: string;
  readonly package_version_id: string;
  readonly package_name: string;
  readonly sessions: number;
  readonly scope_branch_id: string | null;
  readonly validity_days: number | null;
  readonly credited_account_id: string | null;
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; errno?: unknown; cause?: unknown };
  if (rec.code === 'ER_NO_SUCH_TABLE' || rec.errno === 1146) return true;
  if (rec.cause && rec.cause !== err) return isMissingTableError(rec.cause);
  return false;
}

export interface CreditPackageForPaymentInput {
  readonly tenantId: string;
  readonly paymentId: string;
  readonly now?: Date | undefined;
  readonly correlationId?: string | undefined;
  /** Em retries de pagamento já `approved`, evita leituras/gravações extras quando já creditado. */
  readonly onlyIfUncredited?: boolean | undefined;
}

/**
 * Credita as sessões congeladas em `payments_package_purchase` quando o pagamento de pacote é
 * aprovado (cartão síncrono ou webhook assíncrono do Pix). Aceita `trx` para rodar na mesma
 * transação da transição de `payments_payment.state = 'approved'`.
 *
 * Módulo separado de `purchase.ts` para evitar ciclo (`purchase -> checkout -> on-approved`).
 * 100% idempotente via `ux_balance_purchase` em `payments_balance_account`.
 * Tolera apenas `ER_NO_SUCH_TABLE` em bancos legados sem a migração `0019`; qualquer outro erro é
 * propagado para reverter/retentar a transação.
 */
export async function creditPackageForPayment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbOrTrx: Kysely<any> | Transaction<any>,
  input: CreditPackageForPaymentInput,
): Promise<BalanceState | null> {
  let purchase: PackagePurchaseRow | undefined;
  try {
    purchase = (await dbOrTrx
      .selectFrom('payments_package_purchase')
      .selectAll()
      .where('payment_id', '=', input.paymentId)
      .executeTakeFirst()) as PackagePurchaseRow | undefined;
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }

  if (!purchase) return null;
  if (purchase.credited_account_id && input.onlyIfUncredited) return null;

  const now = input.now ?? new Date();
  const validityDays = purchase.validity_days === null || purchase.validity_days === undefined
    ? null
    : Number(purchase.validity_days);
  const expiresAt = validityDays !== null && validityDays > 0
    ? new Date(now.getTime() + validityDays * DAY_MS)
    : null;

  const state = await creditPackage(dbOrTrx, {
    tenantId: input.tenantId,
    consumerId: purchase.consumer_id,
    businessId: purchase.business_id,
    packageVersionId: purchase.package_version_id,
    sessions: Number(purchase.sessions),
    scopeBranchId: purchase.scope_branch_id ?? null,
    expiresAt,
    purchasePaymentId: purchase.payment_id,
    correlationId: input.correlationId,
    now,
  });

  if (!purchase.credited_account_id) {
    await dbOrTrx
      .updateTable('payments_package_purchase')
      .set({ credited_account_id: state.account_id })
      .where('payment_id', '=', purchase.payment_id)
      .where('credited_account_id', 'is', null)
      .execute();
  }

  return state;
}

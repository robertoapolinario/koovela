import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import { applyPackageSession, reservePackageSession, type PackageSessionRef } from '../appointments/package-sessions.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb, SeriesPaymentMode } from '../db.ts';

/**
 * Pagamento das vezes da série (spec 013, T014/T043; research R6): cada vez de uma série com pacote reserva
 * uma sessão no livro da 012 (REQ-SER-004), e cada vez de uma série com sinal nasce com o sinal exigido pela
 * política, cobrado depois por `deposit-charge.ts` (REQ-SER-003).
 */
export interface PackageTarget {
  readonly tenantId: string;
  readonly accountId: string;
  readonly consumerId: string;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
}

/**
 * Sessão reservada antes de mudar a série, para recusar na hora um pacote sem saldo, vencido, de outra
 * filial, de outro serviço ou de outra pessoa. A primeira vez que precisar a usa; se sobrar, volta ao pacote.
 */
export interface HeldSession {
  ref: PackageSessionRef | null;
}

const UNAVAILABLE = new Set([
  'payments.insufficient_balance',
  'payments.balance_expired',
  'payments.balance_wrong_branch',
  'payments.balance_not_found',
  'scheduling.package_item_mismatch',
]);

/** O pacote não cobre a vez (regra, não falha de rede): a série passa a esperar pagamento. */
export const isPackageUnavailable = (err: unknown): err is AppError => err instanceof AppError && UNAVAILABLE.has(String(err.code));

export function packageTargetOf(
  tenantId: string,
  series: Pick<SchedulingTenantDb['scheduling_series'], 'payment_mode' | 'package_account_id' | 'consumer_id' | 'branch_id'>,
  item: { readonly item_kind: 'service' | 'combo'; readonly item_id: Buffer },
): PackageTarget | null {
  if (series.payment_mode !== 'package' || !series.package_account_id) return null;
  return {
    tenantId,
    accountId: binToUuid(series.package_account_id),
    consumerId: binToUuid(series.consumer_id),
    branchId: binToUuid(series.branch_id),
    itemKind: item.item_kind,
    itemId: binToUuid(item.item_id),
  };
}

export async function reserveSession(ports: SchedulingPorts, target: PackageTarget, reservationId: string = newId()): Promise<PackageSessionRef> {
  const ref: PackageSessionRef = { accountId: target.accountId, reservationId };
  await reservePackageSession(ports, { ...target, ref });
  return ref;
}

/** Devolve uma reserva que não virou atendimento. Falha aqui não esconde o erro de quem chamou. */
export async function returnSession(ports: SchedulingPorts, target: PackageTarget, ref: PackageSessionRef): Promise<void> {
  await applyPackageSession(ports, { tenantId: target.tenantId, ref, op: 'release', consumerId: target.consumerId, branchId: target.branchId }).catch(() => undefined);
}

export async function closeHeldSession(ports: SchedulingPorts, target: PackageTarget | null, held: HeldSession | undefined): Promise<void> {
  if (!target || !held?.ref) return;
  const ref = held.ref;
  held.ref = null;
  await returnSession(ports, target, ref);
}

/** Sinal que a política exige desta vez, em centavos; `null` quando a série não cobra sinal ou nada é exigido. */
export async function depositDueCents(
  ports: SchedulingPorts,
  tenantId: string,
  series: Pick<SchedulingTenantDb['scheduling_series'], 'payment_mode' | 'business_id' | 'branch_id' | 'consumer_id'>,
  item: { readonly item_kind: 'service' | 'combo'; readonly item_id: Buffer },
  at: Date,
  priceCents: bigint,
): Promise<bigint | null> {
  if (series.payment_mode !== 'deposit_per_occurrence') return null;
  const policy = await ports.policy?.getActivePolicyVersion?.({
    tenantId,
    businessId: binToUuid(series.business_id),
    branchId: binToUuid(series.branch_id),
    itemKind: item.item_kind,
    itemId: binToUuid(item.item_id),
    at,
    consumerId: binToUuid(series.consumer_id),
    priceCents,
  });
  return policy?.requires_payment && policy.deposit_cents && policy.deposit_cents > 0n ? policy.deposit_cents : null;
}

export interface PaymentChoice {
  readonly payment_mode: SeriesPaymentMode;
  readonly package_account_id?: string | undefined;
  readonly authorize_auto_charge?: boolean | undefined;
}

/**
 * Regras da forma de pagamento, na criação e na troca (REQ-SER-003): devolve o cartão autorizado no sinal por
 * ocorrência. "No local" pelo consumidor é recusado quando a política exige sinal.
 */
export async function paymentGate(
  ports: SchedulingPorts,
  choice: PaymentChoice,
  ctx: {
    readonly tenantId: string;
    readonly consumerId: string;
    readonly businessId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
    readonly at: Date;
    readonly byConsumer: boolean;
  },
): Promise<string | null> {
  if (choice.payment_mode === 'package') {
    if (!choice.package_account_id) throw new AppError('series.package_required', 422);
    return null;
  }
  if (choice.payment_mode === 'deposit_per_occurrence') {
    if (choice.authorize_auto_charge !== true) throw new AppError('series.auto_charge_consent_required', 422);
    const consent = await ports.payments?.getRecurringConsent?.({ tenantId: ctx.tenantId, consumerId: ctx.consumerId });
    if (!consent) throw new AppError('series.auto_charge_consent_required', 422);
    return consent.saved_card_id;
  }
  if (ctx.byConsumer) {
    const policy = await ports.policy?.getActivePolicyVersion?.({
      tenantId: ctx.tenantId,
      businessId: ctx.businessId,
      branchId: ctx.branchId,
      itemKind: ctx.itemKind,
      itemId: ctx.itemId,
      at: ctx.at,
    });
    if (policy?.requires_payment) throw new AppError('series.payment_required', 422);
  }
  return null;
}

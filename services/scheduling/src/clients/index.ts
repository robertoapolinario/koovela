import { httpCatalogClient, type CatalogPort } from './catalog.ts';
import { httpIdentityClient, type IdentityPort } from './identity.ts';
import { httpPaymentsClient, type PaymentsPort } from './payments.ts';
import { httpTenancyClient, type TenancyPort } from './tenancy.ts';
import { httpWorkforceClient, type WorkforcePort } from './workforce.ts';
import { defaultSubjectDurationPort, type SubjectDurationPort } from '../availability/subject-duration.ts';

export type { CatalogPort, ComboPlanStep, ResolvedComboPlan, ResolvedServiceVersion } from './catalog.ts';
export type { IdentityPort } from './identity.ts';
export type { BalanceOp, PaymentsPort } from './payments.ts';
export type { BranchSummaryView, BusinessSummaryView, OpeningHoursView, TenancyPort, TenantStatusView } from './tenancy.ts';
export type { CommissionQuoteSnapshotDto, EligibleProfessionalDto, TimeOffConflictDto, WorkIntervalDto, WorkIntervalsResponse, WorkforcePort } from './workforce.ts';
export type { SubjectDurationPort, SubjectDurationResolution } from '../availability/subject-duration.ts';

export interface PolicyPort {
  getActivePolicyVersion?(input: {
    readonly tenantId: string;
    readonly businessId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
    readonly at: Date;
    /** Consumidor e preço do agendamento: com eles, a porta calcula o sinal exigido (012, T028). */
    readonly consumerId?: string | undefined;
    readonly priceCents?: bigint | undefined;
  }): Promise<{
    readonly policy_version_id: string;
    readonly requires_payment: boolean;
    readonly deposit_cents?: bigint | null | undefined;
    readonly summary_text?: string | undefined;
    readonly free_cancel_until_hours?: number | null | undefined;
    readonly no_show_tolerance_min?: number | undefined;
  } | null>;
}

/**
 * Consentimento de cobrança recorrente no cartão salvo (012, `payments_saved_card.consent_recurring_at`),
 * exigido pela série com sinal por ocorrência, e a cobrança desse sinal (spec 013, REQ-SER-003).
 */
export type PaymentsConsentPort = Pick<PaymentsPort, 'getRecurringConsent' | 'createRecurringCharge' | 'getIdleFeeBps' | 'getChargedIdleFee'>;

export interface LoyaltyPort {
  getActiveRuleVersion?(input: {
    readonly tenantId: string;
    readonly businessId: string;
    readonly at: Date;
  }): Promise<{ readonly loyalty_rule_version_id: string } | null>;
}

export interface CampaignOfferPort {
  redeemOffer?(input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly offerId: string;
    readonly consumerId: string;
  }): Promise<{ readonly applied: boolean; readonly discount_cents: bigint }>;
}

export interface GiftCardPort {
  applyBalance?(input: {
    readonly tenantId: string;
    readonly appointmentId: string;
    readonly code: string;
    readonly amountCents: bigint;
  }): Promise<{ readonly applied_cents: bigint }>;
}

export interface SchedulingPorts {
  readonly tenancy: TenancyPort;
  readonly catalog: CatalogPort;
  readonly workforce: WorkforcePort;
  readonly subjectDuration: SubjectDurationPort;
  readonly identity?: IdentityPort | undefined;
  readonly policy?: PolicyPort | undefined;
  readonly loyalty?: LoyaltyPort | undefined;
  readonly campaign?: CampaignOfferPort | undefined;
  readonly giftCard?: GiftCardPort | undefined;
  /** Pagamentos da 012: o livro de saldos (T057) e, na série, só o consentimento recorrente (013). */
  readonly payments?: PaymentsPort | PaymentsConsentPort | undefined;
}

export function defaultPorts(opts: {
  readonly coreBaseUrl?: string | undefined;
  readonly gatewayToken?: () => string | undefined;
  readonly tenancyToken?: () => string | undefined;
  readonly catalogToken?: () => string | undefined;
  readonly workforceToken?: () => string | undefined;
  readonly identityToken?: () => string | undefined;
  readonly paymentsToken?: () => string | undefined;
}): SchedulingPorts {
  const baseUrl = opts.coreBaseUrl ?? 'http://127.0.0.1:8080';
  return {
    tenancy: httpTenancyClient({ baseUrl, token: opts.tenancyToken ?? (() => undefined), gatewayToken: opts.gatewayToken }),
    catalog: httpCatalogClient({ baseUrl, token: opts.catalogToken ?? (() => undefined), gatewayToken: opts.gatewayToken }),
    workforce: httpWorkforceClient({ baseUrl, token: opts.workforceToken ?? (() => undefined) }),
    subjectDuration: defaultSubjectDurationPort(),
    identity: httpIdentityClient({ baseUrl, token: opts.identityToken ?? (() => undefined) }),
    payments: httpPaymentsClient({ baseUrl, token: opts.paymentsToken ?? (() => undefined) }),
  };
}

import { AppError } from '@koovela/platform-errors';
import {
  ACTOR_HEADER,
  BRANCH_SCOPE_HEADER,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';

const FORWARDED_HEADERS = [
  GATEWAY_TOKEN_HEADER,
  ACTOR_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
  BRANCH_SCOPE_HEADER,
] as const;

/**
 * Resolução da identidade canônica `professional_id` do colaborador autenticado via 007 (`GET /v1/pro/profile`).
 */
export interface WorkforceSelfPort {
  getOwnProfessionalId(input: {
    readonly tenantId: string;
    readonly headers: Readonly<Record<string, unknown>>;
  }): Promise<string | null>;
}

export function httpWorkforceSelfClient(opts: { readonly baseUrl: string }): WorkforceSelfPort {
  return {
    async getOwnProfessionalId(input) {
      const forwarded: Record<string, string> = {};
      for (const name of FORWARDED_HEADERS) {
        const value = input.headers[name];
        if (typeof value === 'string' && value.length > 0) {
          forwarded[name] = value;
        }
      }
      forwarded[TENANT_HEADER] = input.tenantId;

      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/v1/pro/profile`, {
          headers: forwarded,
          signal: AbortSignal.timeout(3000),
        });
      } catch (err) {
        throw new AppError('platform.dependency_unavailable', 503, { cause: err });
      }

      if (res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);

      const body = (await res.json()) as { professional_id?: unknown };
      return typeof body.professional_id === 'string' && body.professional_id.trim().length > 0
        ? body.professional_id.trim()
        : null;
    },
  };
}

export interface CommissionQuoteInput {
  readonly tenantId: string;
  readonly professionalId: string;
  readonly serviceId: string;
  readonly fullPriceCents: bigint;
  readonly discountCents: bigint;
  readonly ruleVersionId?: string | null | undefined;
  readonly settingsVersionId?: string | null | undefined;
  readonly at?: Date | undefined;
}

export interface CommissionQuoteResult {
  readonly baseCents: bigint;
  readonly commissionCents: bigint;
  readonly ownerShareCents: bigint;
  readonly ruleVersionId: string;
  readonly settingsVersionId: string;
}

/**
 * Cotação determinística de comissão no domínio 007 (`POST /v1/internal/workforce/commission/quote`, T023 / D17).
 */
export interface WorkforceCommissionPort {
  quoteCommission(input: CommissionQuoteInput): Promise<CommissionQuoteResult | null>;
}

export function httpWorkforceCommissionClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
}): WorkforceCommissionPort {
  return {
    async quoteCommission(input) {
      const tok = opts.token();
      if (!tok) return null;

      const bodyPayload: Record<string, unknown> = {
        professional_id: input.professionalId,
        service_id: input.serviceId,
        full_price: { amount_cents: Number(input.fullPriceCents), currency: 'BRL' },
        discount: { amount_cents: Number(input.discountCents), currency: 'BRL' },
      };
      if (input.at) bodyPayload.at = input.at.toISOString();
      if (input.ruleVersionId) bodyPayload.rule_version_id = input.ruleVersionId;
      if (input.settingsVersionId) bodyPayload.settings_version_id = input.settingsVersionId;

      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/v1/internal/workforce/commission/quote`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tok}`,
            [TENANT_HEADER]: input.tenantId,
            'content-type': 'application/json',
          },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(3000),
        });
      } catch (err) {
        throw new AppError('platform.dependency_unavailable', 503, { cause: err });
      }

      // Só a falta de regra é comissão zero (REQ-EQP-046). Outro 404, ou a versão congelada que não existe mais,
      // para a cobrança em vez de zerar em silêncio a parte do colaborador.
      if (res.status === 404 && !input.ruleVersionId) {
        const problem = (await res.json().catch(() => null)) as { code?: unknown } | null;
        if (!problem?.code || problem.code === 'workforce.commission_rule_missing') return null;
      }
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);

      const body = (await res.json()) as {
        base: { amount_cents: unknown };
        commission: { amount_cents: unknown };
        owner_share: { amount_cents: unknown };
        rule_version_id: string;
        settings_version_id: string;
      };
      return {
        baseCents: BigInt(String(body.base.amount_cents)),
        commissionCents: BigInt(String(body.commission.amount_cents)),
        ownerShareCents: BigInt(String(body.owner_share.amount_cents)),
        ruleVersionId: body.rule_version_id,
        settingsVersionId: body.settings_version_id,
      };
    },
  };
}

/** Cotação de comissão já presa ao tenant, no formato que `resolveCheckoutSplitPlan` recebe. */
export function commissionQuoteLookup(
  workforceCommission: WorkforceCommissionPort | undefined,
  tenantId: string,
): ((input: Omit<CommissionQuoteInput, 'tenantId'>) => Promise<CommissionQuoteResult | null>) | undefined {
  return workforceCommission
    ? (input) => workforceCommission.quoteCommission({ ...input, tenantId })
    : undefined;
}

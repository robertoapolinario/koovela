import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER } from '@koovela/platform-tenancy';

/** Vertical do negócio na 005 (`getBusinessesSummaryInternal`), para o split de saúde (REQ-PAG-046). */
export interface TenancyVerticalPort {
  /** `true` quando a vertical do negócio tem as restrições de saúde (`health_restrictions`). */
  isHealthBusiness(tenantId: string, businessId: string): Promise<boolean>;
}

/**
 * Cliente HTTP para `GET /v1/internal/tenancy/businesses/summary`. Falha fechada: sem credencial, com a 005
 * fora do ar, sem o negócio ou sem o campo, a cobrança para com 503 em vez de aplicar percentual em saúde.
 */
export function httpTenancyVerticalClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
}): TenancyVerticalPort {
  return {
    async isHealthBusiness(tenantId, businessId) {
      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/v1/internal/tenancy/businesses/summary`, {
          headers: { authorization: `Bearer ${opts.token() ?? ''}`, [TENANT_HEADER]: tenantId },
          signal: AbortSignal.timeout(3000),
        });
      } catch (err) {
        throw new AppError('platform.dependency_unavailable', 503, { cause: err });
      }
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);
      const body = (await res.json()) as {
        items?: readonly { readonly business_id?: unknown; readonly health_restrictions?: unknown }[];
      };
      const business = body.items?.find((b) => b.business_id === businessId);
      if (typeof business?.health_restrictions !== 'boolean') {
        throw new AppError('platform.dependency_unavailable', 503);
      }
      return business.health_restrictions;
    },
  };
}

/** Consulta da vertical já presa ao tenant, no formato que `resolveCheckoutSplitPlan` recebe. */
export function healthLookup(
  tenancy: TenancyVerticalPort | undefined,
  tenantId: string,
): ((businessId: string) => Promise<boolean>) | undefined {
  return tenancy ? (businessId) => tenancy.isHealthBusiness(tenantId, businessId) : undefined;
}

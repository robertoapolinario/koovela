import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER } from '@koovela/platform-tenancy';

/**
 * Dados congeláveis do pacote de sessões vindos do catálogo (spec 006), usados na compra de pacote
 * pela spec 012 (T056/T078; REQ-PAG-060/062).
 */
export interface CatalogPackageInfo {
  readonly package_id: string;
  readonly package_version_id: string;
  readonly business_id: string;
  readonly name: string;
  readonly sessions: number;
  readonly price_cents: bigint;
  readonly scope_branch_id: string | null;
  readonly scope?: 'purchase_branch' | 'all_branches' | undefined;
  readonly validity_days: number | null;
  readonly active: boolean;
}

export interface CatalogPackagePort {
  getPackageForPurchase(tenantId: string, packageId: string): Promise<CatalogPackageInfo | null>;
}

/**
 * Cliente HTTP para `GET /v1/internal/catalog/packages/{package_id}/version?at=...`.
 * Pacotes `on_site_only` (saúde, [D47]) ou fora do estado `active` voltam com `active: false` e são
 * recusados como indisponíveis no checkout online.
 */
export function httpCatalogPackageClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
  readonly now?: () => Date;
}): CatalogPackagePort {
  return {
    async getPackageForPurchase(tenantId, packageId) {
      const at = (opts.now?.() ?? new Date()).toISOString();
      const qs = new URLSearchParams({ at });
      const res = await fetch(
        `${opts.baseUrl}/v1/internal/catalog/packages/${encodeURIComponent(packageId)}/version?${qs.toString()}`,
        {
          headers: {
            authorization: `Bearer ${opts.token() ?? ''}`,
            [TENANT_HEADER]: tenantId,
          },
        },
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);
      const body = (await res.json()) as Record<string, unknown>;
      const priceObj =
        body.price && typeof body.price === 'object' ? (body.price as Record<string, unknown>) : undefined;
      const rawPrice = priceObj?.amount_cents;
      let priceCents: bigint;
      if (typeof rawPrice === 'bigint') {
        if (rawPrice < 0n) throw new AppError('platform.dependency_unavailable', 503);
        priceCents = rawPrice;
      } else if (typeof rawPrice === 'number') {
        if (!Number.isSafeInteger(rawPrice) || rawPrice < 0) {
          throw new AppError('platform.dependency_unavailable', 503);
        }
        priceCents = BigInt(rawPrice);
      } else if (typeof rawPrice === 'string') {
        const trimmed = rawPrice.trim();
        if (!/^\d+$/.test(trimmed)) {
          throw new AppError('platform.dependency_unavailable', 503);
        }
        priceCents = BigInt(trimmed);
      } else {
        throw new AppError('platform.dependency_unavailable', 503);
      }
      const rawScope = body.scope;
      const scope =
        rawScope === 'purchase_branch' || rawScope === 'all_branches' ? rawScope : undefined;
      const sellChannel = body.sell_channel;
      const state = body.state;
      const active =
        (state === undefined || state === 'active') && sellChannel !== 'on_site_only';
      return {
        package_id: String(body.package_id),
        package_version_id: String(body.package_version_id),
        business_id: typeof body.business_id === 'string' ? body.business_id : '',
        name: typeof body.name === 'string' ? body.name : '',
        sessions: Number(body.sessions),
        price_cents: priceCents,
        scope_branch_id: null,
        ...(scope ? { scope } : {}),
        validity_days: typeof body.validity_days === 'number' ? body.validity_days : null,
        active,
      };
    },
  };
}

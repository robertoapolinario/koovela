import { GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';

export interface ResolvedServiceVersion {
  readonly service_id: string;
  readonly service_version_id: string;
  readonly branch_price_version_id?: string | null | undefined;
  readonly duration_min: number;
  readonly prep_min: number;
  readonly cleanup_min: number;
  readonly price_kind?: 'fixed' | 'from' | undefined;
  readonly price?: { readonly amount_cents: bigint | string; readonly currency: string } | undefined;
  readonly name?: string | undefined;
  readonly visibility?: 'public' | 'internal' | undefined;
}

export interface ComboPlanStep {
  readonly position: number;
  readonly service_id: string;
  readonly service_version_id: string;
  readonly duration_min: number;
  readonly prep_min: number;
  readonly cleanup_min: number;
  /** Rateio do desconto do combo nesta etapa (REQ-CAT-034). */
  readonly discount_share?: { readonly amount_cents: bigint | string; readonly currency: string } | undefined;
}

export interface ResolvedComboPlan {
  readonly combo_version_id: string;
  readonly professional_rule: 'same_for_all' | 'per_step';
  readonly gap_min: number;
  readonly price?: { readonly amount_cents: bigint | string; readonly currency: string } | undefined;
  readonly name?: string | undefined;
  readonly visibility?: 'public' | 'internal' | undefined;
  readonly steps: readonly ComboPlanStep[];
}

export interface CatalogPort {
  getServiceVersionAt(input: { readonly tenantId: string; readonly serviceId: string; readonly branchId: string; readonly at: Date }): Promise<ResolvedServiceVersion | null>;
  getComboPlan(input: { readonly tenantId: string; readonly comboId: string; readonly branchId: string; readonly at: Date }): Promise<ResolvedComboPlan | null>;
  isItemPubliclyVisible(input: { readonly tenantId: string; readonly slug: string; readonly itemKind: 'service' | 'combo'; readonly itemId: string }): Promise<boolean>;
  /** Serviço ou combo coberto por uma versão de pacote (T057); null se a versão não for de pacote. */
  getPackageItem?(input: { readonly tenantId: string; readonly packageVersionId: string }): Promise<{ readonly item_kind: 'service' | 'combo'; readonly item_id: string } | null>;
}

export function httpCatalogClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
  readonly gatewayToken?: (() => string | undefined) | undefined;
}): CatalogPort {
  return {
    async getPackageItem({ tenantId, packageVersionId }) {
      const tok = opts.token();
      if (!tok) throw new Error('CATALOG_SERVICE_TOKEN ausente para conferir o pacote');
      const res = await fetch(`${opts.baseUrl}/v1/internal/catalog/versions/${encodeURIComponent(packageVersionId)}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`catalog getVersionById falhou: ${res.status}`);
      const body = (await res.json()) as { kind: string; data: { item_kind?: 'service' | 'combo'; item_id?: string } };
      return body.kind === 'package' && body.data.item_kind && body.data.item_id ? { item_kind: body.data.item_kind, item_id: body.data.item_id } : null;
    },
    async getServiceVersionAt({ tenantId, serviceId, branchId, at }) {
      const tok = opts.token();
      if (!tok) return null;
      const qs = new URLSearchParams({ branch_id: branchId, at: at.toISOString() });
      const res = await fetch(`${opts.baseUrl}/v1/internal/catalog/services/${serviceId}/version?${qs.toString()}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`catalog getServiceVersionAt falhou: ${res.status}`);
      return (await res.json()) as ResolvedServiceVersion;
    },
    async getComboPlan({ tenantId, comboId, branchId, at }) {
      const tok = opts.token();
      if (!tok) return null;
      const qs = new URLSearchParams({ branch_id: branchId, at: at.toISOString() });
      const res = await fetch(`${opts.baseUrl}/v1/internal/catalog/combos/${comboId}/plan?${qs.toString()}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`catalog getComboPlan falhou: ${res.status}`);
      return (await res.json()) as ResolvedComboPlan;
    },
    async isItemPubliclyVisible({ tenantId, slug, itemKind, itemId }) {
      const gw = opts.gatewayToken?.();
      const headers: Record<string, string> = { 'x-tenant-id': tenantId };
      if (gw) headers[GATEWAY_TOKEN_HEADER] = gw;
      const res = await fetch(`${opts.baseUrl}/v1/public/${encodeURIComponent(slug)}/catalog/items/${itemKind}/${itemId}`, {
        headers,
        signal: AbortSignal.timeout(3000),
      });
      return res.ok;
    },
  };
}

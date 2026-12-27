import { GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';

export interface TenantStatusView {
  readonly tenant_id: string;
  readonly state: 'provisioning' | 'active' | 'migration_pending' | 'suspended' | 'archived' | 'provisioning_failed';
}

export interface BranchSummaryView {
  readonly branch_id: string;
  readonly name: string;
  readonly timezone: string;
  readonly state?: 'draft' | 'active' | 'paused' | 'closed' | undefined;
  readonly address_full?: string | null | undefined;
  readonly neighborhood?: string | null | undefined;
  readonly geo_point?: { readonly lat: number; readonly lng: number } | null | undefined;
}

export interface BusinessSummaryView {
  readonly business_id: string;
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
  readonly state?: 'draft' | 'published' | 'unpublished' | undefined;
  readonly vertical_code: string;
  readonly cluster: string;
  readonly category: string;
  readonly health_restrictions: boolean;
  readonly health_deposit_cents?: string | null | undefined;
  readonly price_display: 'public' | 'never';
  readonly branches: readonly BranchSummaryView[];
}

export interface OpeningHoursView {
  readonly timezone: string;
  readonly version: number;
  readonly weekly: readonly { readonly weekday: number; readonly intervals: readonly { readonly start: string; readonly end: string }[] }[];
  readonly exceptions: readonly {
    readonly date: string;
    readonly kind: 'closed' | 'special_hours';
    readonly intervals: readonly { readonly start: string; readonly end: string }[];
  }[];
}

export interface PublicBusinessInfo {
  readonly business_id: string;
  readonly name: string;
  readonly slug: string;
  readonly branches: readonly {
    readonly branch_id: string;
    readonly name: string;
    readonly address_display?: string | null | undefined;
    readonly neighborhood?: string | null | undefined;
    readonly public_geo_point?: { readonly lat: number; readonly lng: number } | null | undefined;
  }[];
}

export interface TenancyPort {
  getTenantState(input: { readonly tenantId: string }): Promise<TenantStatusView['state'] | null>;
  getBusinessesSummary(input: { readonly tenantId: string }): Promise<BusinessSummaryView[]>;
  getBranchHours(input: { readonly tenantId: string; readonly branchId: string }): Promise<OpeningHoursView | null>;
  getPublicBusiness?(input: { readonly tenantId?: string | undefined; readonly slug: string }): Promise<PublicBusinessInfo | null>;
}

export function httpTenancyClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
  readonly gatewayToken?: (() => string | undefined) | undefined;
}): TenancyPort {
  return {
    async getTenantState({ tenantId }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/tenancy/tenants/${tenantId}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`tenancy getTenantState falhou: ${res.status}`);
      const body = (await res.json()) as TenantStatusView;
      return body.state;
    },
    async getBusinessesSummary({ tenantId }) {
      const tok = opts.token();
      if (!tok) return [];
      const res = await fetch(`${opts.baseUrl}/v1/internal/tenancy/businesses/summary`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`tenancy getBusinessesSummary falhou: ${res.status}`);
      const body = (await res.json()) as { items?: BusinessSummaryView[] };
      return body.items ?? [];
    },
    async getBranchHours({ tenantId, branchId }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/tenancy/branches/${branchId}/hours`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`tenancy getBranchHours falhou: ${res.status}`);
      return (await res.json()) as OpeningHoursView;
    },
    async getPublicBusiness({ tenantId, slug }) {
      const gw = opts.gatewayToken?.();
      const headers: Record<string, string> = {};
      if (tenantId) headers['x-tenant-id'] = tenantId;
      if (gw) headers[GATEWAY_TOKEN_HEADER] = gw;
      const res = await fetch(`${opts.baseUrl}/v1/public/${encodeURIComponent(slug)}`, {
        ...(Object.keys(headers).length ? { headers } : {}),
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404 || !res.ok) return null;
      return (await res.json()) as PublicBusinessInfo;
    },
  };
}

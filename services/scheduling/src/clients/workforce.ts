export interface WorkIntervalDto {
  readonly start: string;
  readonly end: string;
}

export interface WorkIntervalsResponse {
  readonly version: string;
  readonly intervals: readonly WorkIntervalDto[];
}

export interface EligibleProfessionalDto {
  readonly professional_id: string;
  readonly person_id: string | null;
  readonly display_name: string;
  readonly duration_min: number | null;
  readonly price?: { readonly amount_cents: bigint | string; readonly currency: string } | null | undefined;
  readonly valid_from: string;
  readonly override_version_id?: string | null | undefined;
}

export interface CommissionQuoteSnapshotDto {
  readonly rule_version_id: string;
  readonly settings_version_id: string;
}

export interface TimeOffConflictDto {
  readonly has_conflict: boolean;
  readonly items: readonly {
    readonly time_off_id: string;
    readonly starts_at: string;
    readonly ends_at: string;
    readonly kind: string;
    readonly state: 'approved' | 'direct';
  }[];
}

export interface WorkforcePort {
  getWorkIntervals(input: {
    readonly tenantId: string;
    readonly professionalId: string;
    readonly branchId: string;
    readonly from: Date;
    readonly to: Date;
  }): Promise<WorkIntervalsResponse | null>;
  listEligibleProfessionals(input: {
    readonly tenantId: string;
    readonly branchId: string;
    readonly itemKind: 'service' | 'combo';
    readonly itemId: string;
  }): Promise<EligibleProfessionalDto[]>;
  checkTimeOff(input: {
    readonly tenantId: string;
    readonly professionalId: string;
    readonly from: Date;
    readonly to: Date;
  }): Promise<TimeOffConflictDto>;
  getProfessional(input: {
    readonly tenantId: string;
    readonly professionalId: string;
  }): Promise<{ readonly professional_id: string; readonly person_id: string | null; readonly state: 'active' | 'ended'; readonly branch_ids: readonly string[] } | null>;
  quoteCommission?(input: {
    readonly tenantId: string;
    readonly professionalId: string;
    readonly serviceId: string;
    readonly fullPriceCents: bigint;
    readonly at: Date;
  }): Promise<CommissionQuoteSnapshotDto | null>;
}

export function httpWorkforceClient(opts: { readonly baseUrl: string; readonly token: () => string | undefined }): WorkforcePort {
  return {
    async getWorkIntervals({ tenantId, professionalId, branchId, from, to }) {
      const tok = opts.token();
      if (!tok) return null;
      const qs = new URLSearchParams({ branch_id: branchId, from: from.toISOString(), to: to.toISOString() });
      const res = await fetch(`${opts.baseUrl}/v1/internal/workforce/professionals/${professionalId}/work-intervals?${qs.toString()}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`workforce getWorkIntervals falhou: ${res.status}`);
      return (await res.json()) as WorkIntervalsResponse;
    },
    async listEligibleProfessionals({ tenantId, branchId, itemKind, itemId }) {
      const tok = opts.token();
      if (!tok) return [];
      const qs = new URLSearchParams({ branch_id: branchId, item_kind: itemKind, item_id: itemId });
      const res = await fetch(`${opts.baseUrl}/v1/internal/workforce/eligible-professionals?${qs.toString()}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`workforce listEligibleProfessionals falhou: ${res.status}`);
      const body = (await res.json()) as { items?: EligibleProfessionalDto[] };
      return body.items ?? [];
    },
    async checkTimeOff({ tenantId, professionalId, from, to }) {
      const tok = opts.token();
      if (!tok) return { has_conflict: false, items: [] };
      const qs = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      const res = await fetch(`${opts.baseUrl}/v1/internal/workforce/professionals/${professionalId}/time-off/check?${qs.toString()}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return { has_conflict: false, items: [] };
      if (!res.ok) throw new Error(`workforce checkTimeOff falhou: ${res.status}`);
      return (await res.json()) as TimeOffConflictDto;
    },
    async getProfessional({ tenantId, professionalId }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/workforce/professionals/${professionalId}`, {
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`workforce getProfessional falhou: ${res.status}`);
      return (await res.json()) as { professional_id: string; person_id: string | null; state: 'active' | 'ended'; branch_ids: string[] };
    },
    async quoteCommission({ tenantId, professionalId, serviceId, fullPriceCents, at }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/workforce/commission/quote`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': tenantId, 'content-type': 'application/json' },
        body: JSON.stringify({
          professional_id: professionalId,
          service_id: serviceId,
          at: at.toISOString(),
          full_price: { amount_cents: Number(fullPriceCents), currency: 'BRL' },
          discount: { amount_cents: 0, currency: 'BRL' },
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404 || res.status === 422) return null;
      if (!res.ok) throw new Error(`workforce quoteCommission falhou: ${res.status}`);
      const body = (await res.json()) as { rule_version_id: string; settings_version_id: string };
      return { rule_version_id: body.rule_version_id, settings_version_id: body.settings_version_id };
    },
  };
}

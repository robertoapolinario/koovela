import { useCallback, useEffect, useState } from 'react';
import { listBranches, listBusinesses } from '@koovela/sdk/business';

/**
 * Negócio e filiais do tenant ativo (spec 005) para as telas do painel. Na v1.0 o painel abre o primeiro
 * negócio; o seletor de negócio chega com o segundo negócio do mesmo Cliente (US2 cenário 5).
 */
export interface BusinessSummary {
  readonly business_id: string;
  readonly name: string;
  readonly slug: string;
  readonly vertical_code: string;
  readonly state: 'draft' | 'published' | 'unpublished';
  readonly price_display: 'public' | 'never';
  readonly description: string | null;
  readonly health_deposit_cents: string | null;
}
export interface BranchSummary {
  readonly branch_id: string;
  readonly name: string;
  readonly state: 'draft' | 'active' | 'paused' | 'closed';
  readonly timezone: string;
  readonly slug: string | null;
  readonly address_display: string | null;
  readonly contact_phone: string | null;
  readonly cloned_from_branch_id: string | null;
}

export function useCurrentBusiness() {
  const [business, setBusiness] = useState<BusinessSummary | null>();
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const reload = useCallback(async () => {
    // Falha de rede ou sem negócio: o painel mostra o convite para configurar (sem ficar carregando).
    const r = await listBusinesses().catch(() => undefined);
    const first = r?.status === 200 ? ((r.data as unknown as { items: BusinessSummary[] }).items[0] ?? null) : null;
    setBusiness(first);
    if (first) {
      const b = await listBranches({ business_id: first.business_id }).catch(() => undefined);
      setBranches(b?.status === 200 ? (b.data.items as unknown as BranchSummary[]) : []);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { business, branches, reload };
}

export const problemDetail = (data: unknown, fallback: string) => (data as { detail?: string } | undefined)?.detail ?? fallback;

import type { SyntheticTenant } from './generator.ts';

/**
 * Slugs sintéticos para a projeção `koovela_projections.tenancy_business_slug` (spec 003, T061):
 * enquanto a spec 005 não alimenta a projeção por evento, os testes e o ambiente local usam este
 * mapa determinístico (`sintetico-<n>` → tenant).
 */
export interface SyntheticSlug {
  readonly slug: string;
  readonly tenant_id: string;
  readonly state: 'active';
}

export const slugFor = (index: number): string => `sintetico-${index + 1}`;

export function syntheticSlugs(tenants: readonly SyntheticTenant[]): SyntheticSlug[] {
  return tenants.map((t, i) => ({ slug: slugFor(i), tenant_id: t.tenant_id, state: 'active' as const }));
}

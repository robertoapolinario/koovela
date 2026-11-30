import { AppError } from '@koovela/platform-errors';

/**
 * Acessibilidade declarada da filial (spec 005, T073; data-model.md `tenancy_branch.accessibility`),
 * enviada no evento da filial para o filtro da vitrine (024).
 */
export const ACCESSIBILITY = ['step_free_access', 'accessible_restroom', 'parking', 'elevator'] as const;
export type Accessibility = (typeof ACCESSIBILITY)[number];

export function parseAccessibility(v: unknown): Accessibility[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => !(ACCESSIBILITY as readonly string[]).includes(String(x)))) throw new AppError('tenancy.accessibility_invalid', 422);
  return [...new Set(v as Accessibility[])].sort();
}

export const accessibilityOf = (raw: string | string[] | null): Accessibility[] => (raw ? ((typeof raw === 'string' ? JSON.parse(raw) : raw) as Accessibility[]) : []);

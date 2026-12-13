import type { FeeForm } from '@koovela/domain-policy';

/**
 * Formas de multa permitidas pelo back-office (H3; D55).
 * Sem configuração explícita, apenas `record_only` é permitida (nenhum dinheiro se move).
 */
export const DEFAULT_ALLOWED_FEE_FORMS: readonly FeeForm[] = ['record_only'];

export interface FeeFormsConfig {
  readonly allowed_forms: readonly FeeForm[];
  readonly updated_at: Date | null;
}

let inMemoryAllowedForms: readonly FeeForm[] | null = null;
let inMemoryUpdatedAt: Date | null = null;

export function getAllowedFeeForms(): FeeFormsConfig {
  return {
    allowed_forms: inMemoryAllowedForms ?? DEFAULT_ALLOWED_FEE_FORMS,
    updated_at: inMemoryUpdatedAt,
  };
}

export function setAllowedFeeForms(forms: readonly FeeForm[]): FeeFormsConfig {
  const unique = Array.from(new Set(forms));
  inMemoryAllowedForms = unique.length > 0 ? unique : DEFAULT_ALLOWED_FEE_FORMS;
  inMemoryUpdatedAt = new Date();
  return getAllowedFeeForms();
}

export function resetAllowedFeeFormsForTest(): void {
  inMemoryAllowedForms = null;
  inMemoryUpdatedAt = null;
}

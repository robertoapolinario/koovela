import type { FeeForm } from '@koovela/domain-policy';
import type { Kysely } from 'kysely';
import type { SchedulingGlobalDb } from '../db.ts';

/**
 * Formas de multa permitidas pelo back-office (H3; D55; spec 010, T009).
 * Persistidas em `koovela_platform.scheduling_policy_fee_forms` para que `core` e `workers`
 * leiam sempre o mesmo valor. Sem configuração explícita, apenas `record_only` é permitida
 * (nenhum dinheiro se move).
 */
export const DEFAULT_ALLOWED_FEE_FORMS: readonly FeeForm[] = ['record_only'];
const SETTING_KEY = 'allowed_fee_forms';
const VALID_FORMS = new Set<string>(['retain_deposit', 'retain_deposit_and_charge_card', 'record_only']);

export interface FeeFormsConfig {
  readonly allowed_forms: readonly FeeForm[];
  readonly updated_at: Date | null;
}

function parseForms(raw: unknown): readonly FeeForm[] {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(value)) return DEFAULT_ALLOWED_FEE_FORMS;
  const filtered = Array.from(new Set(value.filter((f): f is FeeForm => typeof f === 'string' && VALID_FORMS.has(f))));
  return filtered.length > 0 ? filtered : DEFAULT_ALLOWED_FEE_FORMS;
}

export async function getAllowedFeeForms(db: Kysely<SchedulingGlobalDb>): Promise<FeeFormsConfig> {
  const row = await db
    .selectFrom('scheduling_policy_fee_forms')
    .select(['allowed_forms', 'updated_at'])
    .where('setting_key', '=', SETTING_KEY)
    .executeTakeFirst();
  if (!row) {
    return {
      allowed_forms: DEFAULT_ALLOWED_FEE_FORMS,
      updated_at: null,
    };
  }
  return {
    allowed_forms: parseForms(row.allowed_forms),
    updated_at: new Date(row.updated_at),
  };
}

export async function setAllowedFeeForms(
  db: Kysely<SchedulingGlobalDb>,
  forms: readonly FeeForm[],
  now: Date = new Date(),
): Promise<FeeFormsConfig> {
  const unique = Array.from(new Set(forms.filter((f) => VALID_FORMS.has(f))));
  const effective = unique.length > 0 ? unique : DEFAULT_ALLOWED_FEE_FORMS;
  const payload = JSON.stringify(effective);

  await db
    .insertInto('scheduling_policy_fee_forms')
    .values({
      setting_key: SETTING_KEY,
      allowed_forms: payload,
      updated_at: now,
    })
    .onDuplicateKeyUpdate({
      allowed_forms: payload,
      updated_at: now,
    })
    .execute();

  return {
    allowed_forms: effective,
    updated_at: now,
  };
}

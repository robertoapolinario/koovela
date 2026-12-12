import type { FeeForm } from '@koovela/domain-policy';

export interface PolicyTemplate {
  readonly free_cancel_hours: number;
  readonly free_reschedule_hours: number;
  readonly reschedule_limit: number | null;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly late_cancel_fee_pct: number;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly no_show_fee_pct: number;
  readonly grace_minutes: number;
  readonly block_app_cancel_outside_window: boolean;
  readonly fee_form: FeeForm;
}

export function getVerticalPolicyTemplate(verticalKind: 'beauty' | 'health' | 'other'): PolicyTemplate {
  if (verticalKind === 'health') {
    // D48 + D55: saúde 24h, sem multa percentual; sinal da D48 aplicado quando houver faixa
    return {
      free_cancel_hours: 24,
      free_reschedule_hours: 24,
      reschedule_limit: null,
      late_cancel_fee_pct: 0,
      no_show_fee_pct: 0,
      grace_minutes: 15,
      block_app_cancel_outside_window: false,
      fee_form: 'record_only',
    };
  }
  // D55: beleza 2h, sem multa, sem sinal
  return {
    free_cancel_hours: 2,
    free_reschedule_hours: 2,
    reschedule_limit: null,
    late_cancel_fee_pct: 0,
    no_show_fee_pct: 0,
    grace_minutes: 15,
    block_app_cancel_outside_window: false,
    fee_form: 'record_only',
  };
}

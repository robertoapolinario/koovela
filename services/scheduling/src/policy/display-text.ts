import { createHash } from 'node:crypto';
import type { FeeForm } from '@koovela/domain-policy';

export interface DisplayTextInput {
  readonly free_cancel_hours: number;
  readonly free_reschedule_hours: number;
  readonly reschedule_limit: number | null;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly late_cancel_fee_pct: number;
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  readonly no_show_fee_pct: number;
  readonly grace_minutes: number;
  readonly fee_form: FeeForm;
  readonly is_health?: boolean | undefined;
  readonly health_deposit_cents?: bigint | null | undefined;
  readonly example_price_cents?: bigint | undefined;
}

export function formatBrl(cents: bigint): string {
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, '0');
  return `R$ ${whole.toString()},${frac}`;
}

export function renderPolicyDisplayText(input: DisplayTextInput): {
  readonly display_text: string;
  readonly display_text_sha256: string;
} {
  const parts: string[] = [];
  parts.push(`Cancelamento gratuito até ${input.free_cancel_hours}h antes do horário.`);
  parts.push(`Remarcação gratuita até ${input.free_reschedule_hours}h antes.`);
  if (input.reschedule_limit !== null) {
    parts.push(`Limite de ${input.reschedule_limit} remarcação(ões) por agendamento.`);
  }
  parts.push(`Tolerância de atraso: ${input.grace_minutes} minutos.`);

  if (input.is_health) {
    if (input.health_deposit_cents && input.health_deposit_cents > 0n) {
      parts.push(
        `Sinal de ${formatBrl(input.health_deposit_cents)} pago ao agendar, abatido no atendimento, estornado se cancelar no prazo e retido em falta ou cancelamento tardio.`,
      );
    } else {
      parts.push('Sem multa percentual.');
    }
  } else {
    const exPrice = input.example_price_cents ?? 100_00n;
    const lateEx = (exPrice * BigInt(input.late_cancel_fee_pct)) / 100n;
    const nsEx = (exPrice * BigInt(input.no_show_fee_pct)) / 100n;
    if (input.late_cancel_fee_pct > 0) {
      parts.push(`Cancelamento tardio: multa de ${input.late_cancel_fee_pct}% (ex.: ${formatBrl(lateEx)} em ${formatBrl(exPrice)}).`);
    }
    if (input.no_show_fee_pct > 0) {
      parts.push(`Não comparecimento: multa de ${input.no_show_fee_pct}% (ex.: ${formatBrl(nsEx)} em ${formatBrl(exPrice)}).`);
    }
    if (input.late_cancel_fee_pct === 0 && input.no_show_fee_pct === 0) {
      parts.push('Sem multa de cancelamento ou não comparecimento.');
    }
  }

  const display_text = parts.join(' ');
  const display_text_sha256 = createHash('sha256').update(display_text, 'utf8').digest('hex');
  return { display_text, display_text_sha256 };
}

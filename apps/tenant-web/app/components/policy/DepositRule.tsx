import { t } from '@koovela/i18n';
import { Chip, Field } from '@koovela/ui-web';
import type { PolicyInput } from '@koovela/sdk/policy';
import { parseBrlToCents } from '../payments/RefundAction.tsx';

type ServiceMode = NonNullable<PolicyInput['service_deposit_modes']>[number];
export type DepositMode = NonNullable<ServiceMode['mode']>;
/** "Quando exigir sinal" da P19: a escolha é por serviço; as outras três aplicam a mesma a todos. */
export type DepositWhen = 'each' | DepositMode;
export interface DepositService {
  readonly service_id: string;
  readonly name: string;
}
export interface DepositForm {
  readonly when: DepositWhen;
  readonly modes: Readonly<Record<string, DepositMode>>;
  readonly kind: 'percent' | 'fixed';
  /** Inteiro em % ou valor em reais, como a pessoa digitou. */
  readonly value: string;
  readonly minutes: string;
}
export interface DepositBase {
  readonly deposit_kind: 'percent' | 'fixed';
  readonly deposit_value: number;
  readonly deposit_payment_minutes: number;
  readonly service_deposit_modes: readonly ServiceMode[];
}

const WHEN = ['each', 'all', 'new_or_recent_no_show', 'none'] as const;
const MODES = ['none', 'all', 'new_or_recent_no_show'] as const;
const FALLBACK_MINUTES = 10;

export function depositFrom(base: DepositBase | null, services: readonly DepositService[]): DepositForm {
  const saved = new Map((base?.service_deposit_modes ?? []).map((m) => [m.service_id, m.mode]));
  const modes = Object.fromEntries(services.map((s) => [s.service_id, saved.get(s.service_id) ?? 'none']));
  const distinct = new Set(Object.values(modes));
  const kind = base?.deposit_kind ?? 'percent';
  const value = base?.deposit_value ?? 0;
  return {
    when: distinct.size === 0 ? 'none' : distinct.size === 1 ? ([...distinct][0] as DepositMode) : 'each',
    modes,
    kind,
    value: value === 0 ? '' : kind === 'percent' ? String(value) : (value / 100).toFixed(2).replace('.', ','),
    minutes: String(base?.deposit_payment_minutes ?? FALLBACK_MINUTES),
  };
}

const requires = (form: DepositForm): boolean => Object.values(form.modes).some((m) => m !== 'none');

/** O trecho do sinal no PUT; `undefined` enquanto o valor ou o prazo não servir (percentual de 10 a 100; 5 a 30 minutos). */
export function depositInput(form: DepositForm, base: DepositBase | null): Pick<PolicyInput, 'deposit' | 'service_deposit_modes'> | undefined {
  // Serviço que não está na lista (inativo) mantém a escolha que já tinha.
  const others = (base?.service_deposit_modes ?? []).filter((m) => m.service_id !== undefined && !(m.service_id in form.modes));
  const service_deposit_modes = [...others, ...Object.entries(form.modes).map(([service_id, mode]) => ({ service_id, mode }))];
  if (!requires(form)) {
    return { service_deposit_modes, ...(base ? { deposit: { kind: base.deposit_kind, value: base.deposit_value, payment_minutes: base.deposit_payment_minutes } } : {}) };
  }
  const minutes = /^\d+$/.test(form.minutes.trim()) ? Number(form.minutes) : 0;
  if (minutes < 5 || minutes > 30) return undefined;
  if (form.kind === 'percent') {
    const pct = /^\d+$/.test(form.value.trim()) ? Number(form.value) : 0;
    if (pct < 10 || pct > 100) return undefined;
    return { service_deposit_modes, deposit: { kind: 'percent', value: pct, payment_minutes: minutes } };
  }
  const cents = parseBrlToCents(form.value);
  if (!cents) return undefined;
  return { service_deposit_modes, deposit: { kind: 'fixed', value: Number(cents), payment_minutes: minutes } };
}

/** Sinal na P19 (Figma 14:2227, "Quando exigir sinal"; spec 010 US1, REQ-POL-003, REQ-POL-004). */
export function DepositRule({ form, services, onChange }: { readonly form: DepositForm; readonly services: readonly DepositService[]; readonly onChange: (next: DepositForm) => void }) {
  if (services.length === 0) return <p className="kv-muted">{t('business.policy.deposit_no_services')}</p>;
  const choose = (when: DepositWhen) =>
    onChange({ ...form, when, modes: when === 'each' ? form.modes : Object.fromEntries(services.map((s) => [s.service_id, when])) });
  return (
    <>
      <fieldset className="kv-chips">
        <legend>{t('business.policy.deposit_when')}</legend>
        {WHEN.map((when) => (
          <Chip key={when} label={t(`business.policy.deposit_when_${when}`)} selected={form.when === when} onClick={() => choose(when)} />
        ))}
      </fieldset>
      <p className="kv-muted">{t(form.when === 'all' || form.when === 'new_or_recent_no_show' ? 'business.policy.deposit_hint_same' : 'business.policy.deposit_hint')}</p>
      {form.when === 'each'
        ? services.map((s) => (
            <label key={s.service_id} className="kv-field">
              <span>{s.name}</span>
              <select className="kv-select" value={form.modes[s.service_id] ?? 'none'} onChange={(e) => onChange({ ...form, modes: { ...form.modes, [s.service_id]: e.target.value as DepositMode } })}>
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {t(`business.policy.deposit_mode_${m}`)}
                  </option>
                ))}
              </select>
            </label>
          ))
        : null}
      {requires(form) ? (
        <>
          <label className="kv-field">
            <span>{t('business.policy.deposit_kind')}</span>
            <select className="kv-select" value={form.kind} onChange={(e) => onChange({ ...form, kind: e.target.value as DepositForm['kind'], value: '' })}>
              <option value="percent">{t('business.policy.deposit_kind_percent')}</option>
              <option value="fixed">{t('business.policy.deposit_kind_fixed')}</option>
            </select>
          </label>
          <Field
            name="deposit_value"
            label={t(`business.policy.deposit_value_${form.kind}`)}
            inputMode={form.kind === 'percent' ? 'numeric' : 'decimal'}
            required
            value={form.value}
            onChange={(e) => onChange({ ...form, value: e.target.value })}
          />
          <Field
            name="deposit_minutes"
            label={t('business.policy.deposit_minutes')}
            type="number"
            inputMode="numeric"
            min={5}
            max={30}
            required
            value={form.minutes}
            onChange={(e) => onChange({ ...form, minutes: e.target.value })}
          />
        </>
      ) : null}
    </>
  );
}

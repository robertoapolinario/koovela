import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Alert, Button, EmptyState, Field, Skeleton } from '@koovela/ui-web';
import { listServices } from '@koovela/sdk/catalog';
import { getPolicy, previewPolicy, savePolicy, type PolicyInput } from '@koovela/sdk/policy';
import { DepositRule, depositFrom, depositInput, type DepositForm, type DepositService } from '../components/policy/DepositRule.tsx';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P19 · Política de cancelamento e no-show (Figma P19; spec 010 US1/US6; REQ-POL-*): a versão vigente vem de
 * GET /v1/tenant/policy, o texto ao cliente de POST /v1/tenant/policy/preview e cada gravação (só o dono) cria
 * uma versão nova pelo PUT. O sinal é escolhido por serviço; exceções da versão vigente são mantidas como estão.
 */
export const meta = () => [{ title: `${t('business.policy.title')} · Koovela` }];

type FeeForm = PolicyInput['fee_form'];
interface PolicyVersion {
  readonly number: number;
  readonly status: 'scheduled' | 'active' | 'superseded';
  readonly valid_from: string;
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
  readonly deposit_kind: 'percent' | 'fixed';
  readonly deposit_value: number;
  readonly deposit_payment_minutes: number;
  readonly require_deposit_after_no_shows: number | null;
  readonly service_deposit_modes: NonNullable<PolicyInput['service_deposit_modes']>;
  readonly exceptions: NonNullable<PolicyInput['exceptions']>;
}
interface PolicyState {
  readonly active: PolicyVersion | null;
  readonly scheduled: readonly PolicyVersion[];
  readonly allowed_fee_forms: readonly FeeForm[];
}

const NUMBERS = ['free_cancel_hours', 'free_reschedule_hours', 'late_cancel_fee_pct', 'no_show_fee_pct', 'grace_minutes'] as const;
type NumberKey = (typeof NUMBERS)[number];
/** `deposit` ausente: saúde ou serviços ainda não lidos; o sinal da versão vigente fica como está. */
type Form = Record<NumberKey, string> & { fee_form: FeeForm | ''; deposit?: DepositForm | undefined };
const LIMITS: Record<NumberKey, readonly [number, number]> = {
  free_cancel_hours: [0, 168],
  free_reschedule_hours: [0, 168],
  late_cancel_fee_pct: [0, 100],
  no_show_fee_pct: [0, 100],
  grace_minutes: [5, 60],
};

const fromVersion = (v: PolicyVersion | null): Form => ({
  free_cancel_hours: v ? String(v.free_cancel_hours) : '',
  free_reschedule_hours: v ? String(v.free_reschedule_hours) : '',
  late_cancel_fee_pct: v ? String(v.late_cancel_fee_pct) : '',
  no_show_fee_pct: v ? String(v.no_show_fee_pct) : '',
  grace_minutes: v ? String(v.grace_minutes) : '',
  fee_form: v?.fee_form ?? '',
});

/** Monta a entrada do PUT/preview; undefined enquanto algum campo estiver vazio ou fora do intervalo. */
export function toInput(businessId: string, form: Form, base: PolicyVersion | null): PolicyInput | undefined {
  if (!form.fee_form) return undefined;
  const values = {} as Record<NumberKey, number>;
  for (const key of NUMBERS) {
    const raw = form[key].trim();
    if (!/^\d+$/.test(raw)) return undefined;
    const n = Number(raw);
    const [min, max] = LIMITS[key];
    if (n < min || n > max) return undefined;
    values[key] = n;
  }
  const deposit = form.deposit ? depositInput(form.deposit, base) : {};
  if (!deposit) return undefined;
  return {
    business_id: businessId,
    ...values,
    fee_form: form.fee_form,
    ...(base
      ? {
          reschedule_limit: base.reschedule_limit,
          block_app_cancel_outside_window: base.block_app_cancel_outside_window,
          deposit: { kind: base.deposit_kind, value: base.deposit_value, payment_minutes: base.deposit_payment_minutes },
          service_deposit_modes: base.service_deposit_modes,
          require_deposit_after_no_shows: base.require_deposit_after_no_shows,
          exceptions: base.exceptions,
        }
      : {}),
    ...deposit,
  };
}

/** Serviços ativos do negócio, página por página; `null` se a leitura falhar. */
async function activeServices(businessId: string): Promise<DepositService[] | null> {
  const all: DepositService[] = [];
  let cursor: string | null | undefined;
  do {
    const r = await listServices({ business_id: businessId, state: 'active', limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => undefined);
    if (r?.status !== 200) return null;
    all.push(...(Array.isArray(r.data.items) ? r.data.items : []));
    cursor = r.data.next_cursor;
  } while (cursor);
  return all;
}

const dateFmt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

export default function Policy() {
  const { business } = useCurrentBusiness();
  const [state, setState] = useState<PolicyState>();
  const [form, setForm] = useState<Form>(fromVersion(null));
  const [preview, setPreview] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [services, setServices] = useState<readonly DepositService[] | null>();
  const businessId = business?.business_id;
  // Em saúde vale a taxa de agendamento fixa (005), definida em "Link e QR".
  const health = business?.price_display === 'never';

  useEffect(() => {
    if (!businessId) return;
    void Promise.all([getPolicy({ business_id: businessId }), health ? undefined : activeServices(businessId)]).then(([r, list]) => {
      if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
      const s = r.data as unknown as PolicyState;
      setState(s);
      setServices(list);
      setForm({ ...fromVersion(s.active), deposit: list ? depositFrom(s.active, list) : undefined });
    });
  }, [businessId, health]);

  const input = businessId ? toInput(businessId, form, state?.active ?? null) : undefined;
  const inputKey = input ? JSON.stringify(input) : '';
  useEffect(() => {
    if (!input) return setPreview(undefined);
    let live = true;
    void previewPolicy({ policy: input }).then((r) => {
      if (live && r.status === 200) setPreview((r.data as unknown as { display_text: string }).display_text);
    });
    return () => {
      live = false;
    };
  }, [inputKey]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!input) return;
    setError(undefined);
    setNotice(undefined);
    setSaving(true);
    const r = await savePolicy(input);
    setSaving(false);
    if (r.status !== 200) return setError(problemDetail(r.data, t('business.policy.error')));
    const saved = r.data as unknown as PolicyVersion;
    setNotice(t('business.policy.saved', { number: saved.number }));
    setState((s) => (s ? { ...s, ...(saved.status === 'active' ? { active: saved } : { scheduled: [...s.scheduled, saved] }) } : s));
  }

  if (business === null) {
    return (
      <section className="kv-stack" data-screen-code="P19">
        <h1>{t('business.settings.title')}</h1>
        <EmptyState icon="file" title={t('business.policy.title')}>
          <p>{t('business.policy.no_business')}</p>
        </EmptyState>
      </section>
    );
  }

  return (
    <section className="kv-stack" data-screen-code="P19">
      <h1>{t('business.settings.title')}</h1>
      <SettingsTabs />
      {!state && !error ? <Skeleton shape="card" /> : null}
      {error ? <Alert tone="error" title={t('business.policy.title')}>{error}</Alert> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}
      {state ? (
        <>
          {!state.active ? (
            <Alert tone="info" title={t('business.policy.none_title')}>
              {t('business.policy.none_body')}
            </Alert>
          ) : null}
          <form className="kv-panel kv-stack" onSubmit={save}>
            <h2>{t('business.policy.title')}</h2>
            <p className="kv-muted">{t('business.policy.intro')}</p>
            {NUMBERS.map((key) => (
              <Field
                key={key}
                name={key}
                label={t(`business.policy.${key}`)}
                type="number"
                inputMode="numeric"
                min={LIMITS[key][0]}
                max={LIMITS[key][1]}
                required
                value={form[key]}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              />
            ))}
            {form.deposit && services ? <DepositRule form={form.deposit} services={services} onChange={(deposit) => setForm({ ...form, deposit })} /> : null}
            {health ? <p className="kv-muted">{t('business.policy.deposit_health')}</p> : null}
            {services === null ? <Alert tone="warning" title={t('business.policy.deposit_services_error')} /> : null}
            <fieldset className="kv-stack">
              <legend>{t('business.policy.fee_form')}</legend>
              {state.allowed_fee_forms.map((f) => (
                <label key={f} className="kv-check">
                  <input type="radio" name="fee_form" checked={form.fee_form === f} onChange={() => setForm({ ...form, fee_form: f })} />
                  <span>{t(`business.policy.fee_form_${f}`)}</span>
                </label>
              ))}
            </fieldset>
            <Button type="submit" size="lg" disabled={!input || saving} loading={saving}>
              {t('business.policy.save')}
            </Button>
          </form>
          <div className="kv-panel kv-stack">
            <h2>{t('business.policy.preview_title')}</h2>
            <p data-testid="policy-preview-text">{preview ?? t('business.policy.preview_empty')}</p>
          </div>
          {state.active || state.scheduled.length > 0 ? (
            <div className="kv-panel kv-stack">
              <h2>{t('business.policy.history_title')}</h2>
              <ul>
                {state.active ? <li>{t('business.policy.history_active', { number: state.active.number, date: dateFmt.format(new Date(state.active.valid_from)) })}</li> : null}
                {state.scheduled.map((v) => (
                  <li key={v.number}>{t('business.policy.history_scheduled', { number: v.number, date: dateFmt.format(new Date(v.valid_from)) })}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

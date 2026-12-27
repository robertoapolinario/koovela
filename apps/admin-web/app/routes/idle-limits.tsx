import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { stepUp } from '@koovela/sdk/identity';
import { getIdlePlatformLimits, setIdlePlatformLimits, type IdleLimitsVersion } from '@koovela/sdk/waitlist';
import { Alert, Button, OtpField, Skeleton } from '@koovela/ui-web';

/**
 * G29 · Limites do horário ocioso (spec 014, T051; PEN-18 e D61; Figma 220:20146): o que cada negócio pode configurar.
 * Comercial e SRE gravam uma versão nova, com justificativa e segundo fator, sem segunda aprovação.
 */
export const meta = () => [{ title: `${t('admin.idle_limits.title')} · Koovela` }];

/** Em duas colunas; o prazo de quem foi atendido ocupa a linha toda. */
const PAIRS = ['discount', 'max_offers', 'lead_min', 'lead_max'] as const;
type FieldKey = (typeof PAIRS)[number] | 'since_days';
const RANGE: Record<FieldKey, readonly [number, number]> = { discount: [1, 100], max_offers: [1, 50], lead_min: [0, 720], lead_max: [1, 720], since_days: [1, 3650] };

const formOf = (v: IdleLimitsVersion): Record<FieldKey, string> => ({
  discount: String(v.discount_bps_max / 100),
  max_offers: String(v.max_offers_per_consumer_week),
  lead_min: String(v.lead_min_hours),
  lead_max: String(v.lead_max_hours),
  since_days: String(v.eligible_since_days_max),
});
const day = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });

/** Da mais nova para a mais antiga: a versão termina quando a seguinte começa. */
function periodOf(versions: readonly IdleLimitsVersion[], index: number): string {
  const version = versions[index]!;
  const next = versions[index - 1];
  const from = day.format(new Date(version.created_at));
  const when = next ? t('admin.idle_limits.period', { from, to: day.format(new Date(next.created_at)) }) : t('admin.idle_limits.since', { from });
  return version.author_id ? when : t('admin.idle_limits.initial', { when });
}

export default function IdleLimits() {
  const id = useId();
  const [versions, setVersions] = useState<readonly IdleLimitsVersion[]>();
  const [form, setForm] = useState<Record<FieldKey, string>>();
  const [reason, setReason] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const r = await getIdlePlatformLimits().catch(() => undefined);
    if (r?.status !== 200) return setError((r?.data as { detail?: string } | undefined)?.detail ?? t('admin.idle_limits.load_failed'));
    setVersions(r.data.versions);
    setForm(formOf(r.data.current));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setNotice(undefined);
    setError(undefined);
    if (Number(form.lead_max) <= Number(form.lead_min)) return setError(t('admin.idle_limits.lead_order'));
    setBusy(true);
    try {
      if (code !== null) {
        const confirmed = await stepUp({ method: 'totp', code });
        if (confirmed.status !== 200) return setError((confirmed.data as { detail?: string } | undefined)?.detail ?? t('admin.idle_limits.failed'));
      }
      const r = await setIdlePlatformLimits({
        justification: reason.trim(),
        discount_bps_max: Math.round(Number(form.discount) * 100),
        max_offers_per_consumer_week: Number(form.max_offers),
        lead_min_hours: Number(form.lead_min),
        lead_max_hours: Number(form.lead_max),
        eligible_since_days_max: Number(form.since_days),
      });
      if (r.status === 200) {
        setNotice(t('admin.idle_limits.saved', { version: r.data.version }));
        setReason('');
        setCode(null);
        return await load();
      }
      const problem = r.data as { code?: string; detail?: string } | undefined;
      if (problem?.code === 'identity.step_up_required') return setCode('');
      setError(problem?.detail ?? t('admin.idle_limits.failed'));
    } catch {
      setError(t('admin.idle_limits.failed'));
    } finally {
      setBusy(false);
    }
  }

  const field = (key: FieldKey, hint?: string) => (
    <div key={key} className="kv-field">
      <label htmlFor={`${id}-${key}`}>{t(`admin.idle_limits.${key}`)}</label>
      <input id={`${id}-${key}`} type="number" inputMode="numeric" min={RANGE[key][0]} max={RANGE[key][1]} step={1} required value={form?.[key] ?? ''} aria-describedby={hint ? `${id}-${key}-hint` : undefined} onChange={(e) => form && setForm({ ...form, [key]: e.target.value })} />
      {hint ? <small id={`${id}-${key}-hint`}>{hint}</small> : null}
    </div>
  );
  const sinceDays = field('since_days', t('admin.idle_limits.since_days_hint'));

  return (
    <section className="kv-stack kv-idle" data-screen-code="G29">
      <div>
        <h1>{t('admin.idle_limits.title')}</h1>
        <p className="kv-muted">{t('admin.idle_limits.subtitle')}</p>
      </div>
      {notice ? <Alert tone="success" title={notice} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
      {!versions || !form ? (
        error ? null : <Skeleton shape="card" />
      ) : (
        <form className="kv-stack" onSubmit={save}>
          <div className="kv-idle-board">
            <div className="kv-panel kv-stack">
              <h2>{t('admin.idle_limits.form')}</h2>
              <div className="kv-idle-numbers">
                {PAIRS.map((key) => field(key))}
              </div>
              {sinceDays}
              <div className="kv-field">
                <label htmlFor={`${id}-reason`}>{t('admin.idle_limits.reason')}</label>
                <input id={`${id}-reason`} required minLength={10} maxLength={500} placeholder={t('admin.idle_limits.reason_placeholder')} value={reason} aria-describedby={`${id}-reason-hint`} onChange={(e) => setReason(e.target.value)} />
                <small id={`${id}-reason-hint`}>{t('admin.idle_limits.reason_hint')}</small>
              </div>
            </div>
            <aside className="kv-stack">
              <div className="kv-idle-receive">
                <h2>{t('admin.idle_limits.health_title')}</h2>
                <p>{t('admin.idle_limits.health_body')}</p>
              </div>
              <div className="kv-panel kv-stack">
                <h2 id={`${id}-versions`}>{t('admin.idle_limits.versions')}</h2>
                <ul className="kv-plain kv-idle-versions" aria-labelledby={`${id}-versions`}>
                  {versions.map((v, i) => (
                    <li key={v.version}>
                      <strong>{t(i === 0 ? 'admin.idle_limits.current' : 'admin.idle_limits.past', { version: v.version })}</strong>
                      <small>{periodOf(versions, i)}</small>
                      <small>
                        {t('admin.idle_limits.values', { discount: v.discount_bps_max / 100, offers: v.max_offers_per_consumer_week, min: v.lead_min_hours, max: v.lead_max_hours, days: v.eligible_since_days_max })}
                      </small>
                    </li>
                  ))}
                </ul>
              </div>
            </aside>
          </div>
          {code === null ? null : (
            <div className="kv-panel kv-stack" data-testid="g29-step-up">
              <h2>{t('admin.idle_limits.step_up_title')}</h2>
              <p className="kv-muted">{t('admin.idle_limits.step_up_hint')}</p>
              <OtpField id={`${id}-otp`} value={code} onChange={setCode} />
            </div>
          )}
          <div className="kv-split">
            <p className="kv-muted">{t('admin.idle_limits.second_factor')}</p>
            <Button type="submit" loading={busy} disabled={busy || (code !== null && code.length !== 6)}>
              {t(code === null ? 'admin.idle_limits.save' : 'admin.idle_limits.step_up_submit')}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

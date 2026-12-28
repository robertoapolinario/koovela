import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Chip, Field, OtpField, ProgressBar } from '@koovela/ui-web';
import { changeFlag, listFlags, listFlagVersions, revertFlag, type Flag, type FlagVersion } from '@koovela/sdk/backoffice';
import { stepUp } from '@koovela/sdk/identity';

/**
 * G09 · Feature flags (Figma 18:1236; spec 004, T054; REQ-FLG-008..011): flags com tipo, estado por
 * ambiente, regras, tenants afetados, responsável, data de remoção e último uso; edição com prévia de
 * afetados, justificativa e segundo fator recente (pedido pela borda); histórico e "voltar" num passo.
 * Flags novas nascem em packages/contracts/flags/flags.yaml (research R9), por isso não há "criar" aqui.
 */
export const meta = () => [{ title: `${t('admin.flags.title')} · Koovela` }];

type Env = 'production' | 'dev';
const ENVS: readonly Env[] = ['production', 'dev'];
type Problem = { code?: string; detail?: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ids = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter((x) => UUID.test(x));
const date = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso)) : '—');

function rollout(c: Flag['environments'][string]['config'] | undefined): number {
  if (!c || c.kill_switch_off) return 0;
  if (c.default) return 100;
  return Math.round((c.percentage ?? 0) / 100);
}

export default function Flags() {
  const [env, setEnv] = useState<Env>('production');
  const [flags, setFlags] = useState<Flag[]>([]);
  const [editing, setEditing] = useState<Flag | null>(null);
  const [versions, setVersions] = useState<FlagVersion[]>([]);
  const [form, setForm] = useState({ default: false, killOff: false, include: '', exclude: '', percentage: '0', reshuffle: false, justification: '' });
  const [preview, setPreview] = useState<number | null>(null);
  const [stepUpAction, setStepUpAction] = useState<{ kind: 'save' | 'dry_run' } | { kind: 'revert'; to: number } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const r = await listFlags();
    const items = (r.data as { items?: unknown } | undefined)?.items;
    if (r.status === 200 && Array.isArray(items)) setFlags(items as Flag[]);
    else setError(t('admin.flags.error'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function open(f: Flag) {
    const c = f.environments[env]?.config;
    setEditing(f);
    setPreview(null);
    setStepUpAction(null);
    setOtpCode('');
    setError(undefined);
    setForm({ default: Boolean(c?.default), killOff: Boolean(c?.kill_switch_off), include: (c?.include ?? []).join('\n'), exclude: (c?.exclude ?? []).join('\n'), percentage: String((c?.percentage ?? 0) / 100), reshuffle: false, justification: '' });
    const v = await listFlagVersions(f.flag_key);
    setVersions(v.status === 200 ? v.data.items : []);
  }

  const body = (dryRun: boolean) => ({
    environment: env,
    config: {
      default: form.default,
      ...(form.killOff ? { kill_switch_off: true } : {}),
      ...(ids(form.include).length ? { include: ids(form.include) } : {}),
      ...(ids(form.exclude).length ? { exclude: ids(form.exclude) } : {}),
      ...(Number(form.percentage) > 0 ? { percentage: Math.round(Number(form.percentage) * 100) } : {}),
      ...(form.reshuffle ? { reshuffle: true } : {}),
    },
    justification: form.justification.trim(),
    ...(dryRun ? { dry_run: true } : {}),
  });

  async function submit(dryRun: boolean) {
    if (!editing) return;
    setError(undefined);
    try {
      const r = await changeFlag(editing.flag_key, body(dryRun), { headers: { 'if-match': `"${editing.version}"` } });
      if (r.status !== 200) {
        const p = r.data as Problem | undefined;
        if (p?.code === 'identity.step_up_required') {
          setStepUpAction({ kind: dryRun ? 'dry_run' : 'save' });
          setOtpCode('');
          return setError(t('admin.flags.step_up'));
        }
        return setError(p?.code === 'flags.version_conflict' ? t('admin.flags.conflict') : (p?.detail ?? t('admin.flags.error')));
      }
      if (dryRun) return setPreview(r.data.affected_tenants);
      setStepUpAction(null);
      setOtpCode('');
      setNotice(t('admin.flags.saved', { count: r.data.affected_tenants }));
      setEditing(null);
      await load();
    } catch {
      setError(t('admin.flags.error'));
    }
  }

  async function revert(to: number) {
    if (!editing) return;
    if (form.justification.trim().length < 10) return setError(t('admin.flags.justification_needed'));
    setError(undefined);
    try {
      const r = await revertFlag(editing.flag_key, { to_version: to, justification: form.justification.trim() }, { headers: { 'if-match': `"${editing.version}"` } });
      if (r.status !== 200) {
        const p = r.data as Problem | undefined;
        if (p?.code === 'identity.step_up_required') {
          setStepUpAction({ kind: 'revert', to });
          setOtpCode('');
          return setError(t('admin.flags.step_up'));
        }
        return setError(p?.detail ?? t('admin.flags.error'));
      }
      setStepUpAction(null);
      setOtpCode('');
      setNotice(t('admin.flags.reverted', { version: to }));
      setEditing(null);
      await load();
    } catch {
      setError(t('admin.flags.error'));
    }
  }

  async function confirmStepUp() {
    if (!stepUpAction || otpCode.length !== 6) return;
    setError(undefined);
    setBusy(true);
    try {
      const confirmed = await stepUp({ method: 'totp', code: otpCode });
      if (confirmed.status !== 200) {
        const p = confirmed.data as Problem | undefined;
        return setError(p?.detail ?? t('admin.flags.step_up_invalid'));
      }
      const pending = stepUpAction;
      setStepUpAction(null);
      setOtpCode('');
      if (pending.kind === 'revert') await revert(pending.to);
      else await submit(pending.kind === 'dry_run');
    } catch {
      setError(t('admin.flags.step_up_invalid'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-audit" data-screen-code="G09">
      <div className="kv-team-head">
        <div>
          <h1>{t('admin.flags.title')}</h1>
          <p className="kv-muted">{t('admin.flags.subtitle')}</p>
        </div>
      </div>
      <div className="kv-chips" role="group" aria-label={t('admin.flags.environment')}>
        {ENVS.map((e) => (
          <Chip key={e} selected={env === e} onClick={() => setEnv(e)} label={t(`admin.flags.env_${e}`)} />
        ))}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error && !editing ? <p role="alert">{error}</p> : null}
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{t('admin.flags.col_flag')}</th>
            <th scope="col">{t('admin.flags.col_scope')}</th>
            <th scope="col">{t('admin.flags.col_rollout')}</th>
            <th scope="col">{t('admin.flags.col_updated')}</th>
            <th scope="col">{t('admin.flags.col_on')}</th>
          </tr>
        </thead>
        <tbody>
          {flags.map((f) => {
            const e = f.environments[env];
            const pct = rollout(e?.config);
            return (
              <tr key={f.flag_key} data-testid="flag-row">
                <td>
                  <span className="kv-cell-text">
                    <button type="button" className="kv-link-button" onClick={() => void open(f)}>
                      <strong>{f.flag_key}</strong>
                    </button>
                    <small>
                      {t(`admin.flags.type_${f.type}`)} · {f.owner} · {t(`admin.flags.state_${f.state}`)}
                      {f.remove_by ? ` · ${t('admin.flags.remove_by', { date: date(f.remove_by) })}` : ''}
                    </small>
                  </span>
                </td>
                <td>{e?.config.kill_switch_off ? t('admin.flags.kill_off') : e?.config.include?.length ? t('admin.flags.scope_tenants', { count: e.config.include.length }) : e?.config.verticals?.length ? e.config.verticals.join(', ') : e?.config.default ? t('admin.flags.scope_all') : t('admin.flags.scope_none')}</td>
                <td>
                  <span className="kv-rollout">
                    <ProgressBar value={pct} label={t('admin.flags.rollout_label', { pct, count: e?.affected_tenants ?? 0 })} />
                    <small>{t('admin.flags.rollout_short', { pct, count: e?.affected_tenants ?? 0 })}</small>
                  </span>
                </td>
                <td>
                  {t('admin.flags.version', { version: f.version })} · {f.last_evaluated_at ? t('admin.flags.last_used', { date: date(f.last_evaluated_at) }) : t('admin.flags.never_used')}
                </td>
                <td>
                  <span className="kv-badge" data-status={pct > 0 ? 'confirmed' : 'pending'}>
                    {pct > 0 ? t('admin.flags.on') : t('admin.flags.off')}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="kv-warning" role="note">
        {t('admin.flags.audit_note')}
      </p>
      {editing ? (
        <form className="kv-panel kv-stack" aria-label={t('admin.flags.edit', { key: editing.flag_key })} onSubmit={(e) => (e.preventDefault(), void submit(false))}>
          <h2>{t('admin.flags.edit', { key: editing.flag_key })}</h2>
          <p className="kv-muted">
            {editing.description} · {t(`admin.flags.env_${env}`)}
          </p>
          <label className="kv-check">
            <input type="checkbox" checked={form.default} onChange={(e) => setForm({ ...form, default: e.target.checked })} />
            <span>{t('admin.flags.default_on')}</span>
          </label>
          {editing.type === 'kill_switch' ? (
            <label className="kv-check">
              <input type="checkbox" checked={form.killOff} onChange={(e) => setForm({ ...form, killOff: e.target.checked })} />
              <span>{t('admin.flags.kill_switch')}</span>
            </label>
          ) : null}
          <label className="kv-field">
            <span>{t('admin.flags.include')}</span>
            <textarea className="kv-textarea" rows={3} value={form.include} onChange={(e) => setForm({ ...form, include: e.target.value })} />
          </label>
          <label className="kv-field">
            <span>{t('admin.flags.exclude')}</span>
            <textarea className="kv-textarea" rows={2} value={form.exclude} onChange={(e) => setForm({ ...form, exclude: e.target.value })} />
          </label>
          <Field label={t('admin.flags.percentage')} name="percentage" type="number" min={0} max={100} step={0.01} value={form.percentage} onChange={(e) => setForm({ ...form, percentage: e.target.value })} />
          <label className="kv-check">
            <input type="checkbox" checked={form.reshuffle} onChange={(e) => setForm({ ...form, reshuffle: e.target.checked })} />
            <span>{t('admin.flags.reshuffle')}</span>
          </label>
          <label className="kv-field">
            <span>{t('admin.flags.justification')}</span>
            <textarea className="kv-textarea" rows={2} value={form.justification} onChange={(e) => setForm({ ...form, justification: e.target.value })} minLength={10} maxLength={500} />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          {stepUpAction ? (
            <div className="kv-panel kv-stack" data-testid="flag-step-up">
              <h3>{t('admin.flags.step_up_title')}</h3>
              <p className="kv-muted">{t('admin.flags.step_up_hint')}</p>
              <OtpField id="flag-step-up-otp" value={otpCode} onChange={setOtpCode} />
              <div className="kv-row">
                <Button type="button" onClick={() => void confirmStepUp()} loading={busy} disabled={busy || otpCode.length !== 6}>
                  {t('admin.flags.step_up_submit')}
                </Button>
                <button
                  type="button"
                  className="kv-link-button"
                  onClick={() => {
                    setStepUpAction(null);
                    setOtpCode('');
                  }}
                >
                  {t('admin.flags.cancel')}
                </button>
              </div>
            </div>
          ) : null}
          {preview !== null ? (
            <p role="status" data-testid="flag-preview">
              {t('admin.flags.preview', { count: preview })}
            </p>
          ) : null}
          <div className="kv-row">
            <Button type="button" onClick={() => void submit(true)} disabled={form.justification.trim().length < 10}>
              {t('admin.flags.preview_button')}
            </Button>
            <Button type="submit" disabled={form.justification.trim().length < 10 || preview === null}>
              {t('admin.flags.save')}
            </Button>
            <button
              type="button"
              className="kv-link-button"
              onClick={() => {
                setEditing(null);
                setStepUpAction(null);
                setOtpCode('');
              }}
            >
              {t('admin.flags.cancel')}
            </button>
          </div>
          <h3>{t('admin.flags.history')}</h3>
          <ul className="kv-plain kv-stack">
            {versions.map((v) => (
              <li key={v.version} className="kv-device" data-testid="flag-version">
                <span className="kv-cell-text">
                  <strong>{t('admin.flags.version_env', { version: v.version, env: t(`admin.flags.env_${v.environment}`) })}</strong>
                  <small>
                    {date(v.created_at)} · {v.justification}
                    {v.reverted_from ? ` · ${t('admin.flags.reverted_from', { version: v.reverted_from })}` : ''}
                  </small>
                </span>
                {v.version !== editing.version ? (
                  <button type="button" className="kv-link-button" onClick={() => void revert(v.version)}>
                    {t('admin.flags.revert_to', { version: v.version })}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </form>
      ) : null}
    </section>
  );
}

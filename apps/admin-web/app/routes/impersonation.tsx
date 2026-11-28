import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field, OtpField } from '@koovela/ui-web';
import { endSupportSessionByAgent, listOwnSupportSessions, openSupportSession, stepUp, type ListOwnSupportSessions200 } from '@koovela/sdk/identity';
import clock from '../assets/clock.svg';
import lock from '../assets/lock.svg';

/**
 * G05 · Impersonation (Figma 17:1166; spec 003 US5, T075; REQ-IDN-060..062): nova sessão com tenant,
 * chamado, justificativa (20+ caracteres), escopo (somente leitura por padrão) e duração (15, 30 ou
 * 60 min), confirmada com o segundo fator (ação sensível); lista das sessões ativas do atendente com o
 * tempo restante e "Encerrar sessão".
 */
export const meta = () => [{ title: `${t('admin.support.title')} · Koovela` }];

type Problem = { code?: string; detail?: string };
const DURATIONS = [15, 30, 60] as const;
const remaining = (iso: string, now: number) => {
  const s = Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

const SCOPES = ['read', 'read_write'] as const; // eslint-disable-line i18next/no-literal-string -- valores do contrato, não texto

export default function Impersonation() {
  const [tenant, setTenant] = useState('');
  const [ticket, setTicket] = useState('');
  const [justification, setJustification] = useState('');
  const [scope, setScope] = useState<'read' | 'read_write'>('read');
  const [minutes, setMinutes] = useState<(typeof DURATIONS)[number]>(30);
  const [needsMfa, setNeedsMfa] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [sessions, setSessions] = useState<ListOwnSupportSessions200['sessions']>([]);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    const r = await listOwnSupportSessions();
    if (r.status === 200) setSessions(r.data.sessions.filter((s) => !s.ended_at && new Date(s.expires_at).getTime() > Date.now()));
  }, []);
  useEffect(() => {
    void load();
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [load]);

  async function open() {
    const r = await openSupportSession({ tenant_id: tenant.trim(), justification: justification.trim(), ...(ticket.trim() ? { ticket_ref: ticket.trim() } : {}), duration_minutes: minutes, scope });
    if (r.status === 201) {
      setNotice(t('admin.support.started'));
      setNeedsMfa(false);
      setCode('');
      return load();
    }
    const p = r.data as Problem;
    if (p.code === 'identity.step_up_required') return setNeedsMfa(true);
    setError(p.detail ?? t('staff.login.error'));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      if (needsMfa) {
        const s = await stepUp({ method: 'totp', code });
        if (s.status !== 200) return setError((s.data as Problem).detail ?? t('staff.login.error'));
      }
      await open();
    } finally {
      setBusy(false);
    }
  }

  async function end(id: string) {
    const r = await endSupportSessionByAgent(id);
    if (r.status !== 204) return setError((r.data as Problem | undefined)?.detail ?? t('staff.login.error'));
    setNotice(t('admin.support.ended'));
    await load();
  }

  return (
    <section className="kv-support" data-screen-code="G05">
      <div>
        <h1>{t('admin.support.title')}</h1>
        <p className="kv-muted">{t('admin.support.subtitle')}</p>
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      <div className="kv-support-grid">
        <form className="kv-panel kv-stack" onSubmit={submit} aria-label={t('admin.support.new')} noValidate>
          <h2>{t('admin.support.new')}</h2>
          <Field label={t('admin.support.tenant')} name="tenant" value={tenant} onChange={(e) => setTenant(e.target.value)} />
          <Field label={t('admin.support.ticket')} name="ticket" value={ticket} onChange={(e) => setTicket(e.target.value)} />
          <label className="kv-field">
            <span>{t('admin.support.justification')}</span>
            <textarea className="kv-textarea" rows={4} value={justification} onChange={(e) => setJustification(e.target.value)} minLength={20} maxLength={500} />
          </label>
          <fieldset className="kv-chips">
            <legend>{t('admin.support.scope')}</legend>
            {SCOPES.map((s) => (
              <button key={s} type="button" className="kv-chip" aria-pressed={scope === s} onClick={() => setScope(s)}>
                {t(s === 'read' ? 'admin.support.scope_read' : 'admin.support.scope_write')}
              </button>
            ))}
          </fieldset>
          <fieldset className="kv-chips">
            <legend>{t('admin.support.duration')}</legend>
            {DURATIONS.map((m) => (
              <button key={m} type="button" className="kv-chip" aria-pressed={minutes === m} onClick={() => setMinutes(m)}>
                {t('admin.support.minutes', { n: m })}
              </button>
            ))}
          </fieldset>
          <p className="kv-warning">
            <img src={lock} alt="" width={18} height={18} />
            {t('admin.support.warning')}
          </p>
          {needsMfa ? (
            <div className="kv-stack">
              <span className="kv-muted">{t('admin.support.mfa')}</span>
              <OtpField value={code} onChange={setCode} />
            </div>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          <Button type="submit" loading={busy} disabled={busy || !tenant || justification.trim().length < 20 || (needsMfa && code.length !== 6)}>
            {needsMfa ? t('admin.support.confirm') : t('admin.support.start')}
          </Button>
        </form>
        <section className="kv-stack" aria-labelledby="ativas">
          <h2 id="ativas">{t('admin.support.active')}</h2>
          {sessions.length === 0 ? <p className="kv-muted">{t('admin.support.none')}</p> : null}
          {sessions.map((s) => (
            <article key={s.support_session_id} className="kv-panel kv-stack" data-testid="active-session">
              <div className="kv-row">
                <span className="kv-avatar" aria-hidden="true">
                  {initials(s.agent_name)}
                </span>
                <span className="kv-cell-text">
                  <strong>
                    {s.agent_name} → {s.tenant_id?.slice(0, 8)}
                  </strong>
                  <small>{t(s.read_only ? 'admin.support.scope_label_read' : 'admin.support.scope_label_write')}</small>
                </span>
              </div>
              <p className="kv-remaining">
                <img src={clock} alt="" width={16} height={16} />
                {t('admin.support.remaining', { time: remaining(s.expires_at, now) })}
              </p>
              <Button type="button" variant="secondary" onClick={() => void end(s.support_session_id)}>
                {t('admin.support.end')}
              </Button>
            </article>
          ))}
        </section>
      </div>
    </section>
  );
}

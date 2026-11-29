import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { endSupportSessionByTenant, listTenantSupportSessions, type ListTenantSupportSessions200 } from '@koovela/sdk/identity';

/**
 * P26 › Sessões de suporte (spec 003, T076; REQ-IDN-062): lista das sessões do tenant com atendente,
 * motivo, período e ações registradas, e "Encerrar agora" para a sessão em andamento. Seção de
 * Configurações (P26, Figma 15:3294), montada com os componentes da 001 (tabela, Selo de status 3:57).
 */
export const meta = () => [{ title: `${t('staff.support.title')} · Koovela` }];
const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export default function SupportSessions() {
  const [sessions, setSessions] = useState<ListTenantSupportSessions200['sessions']>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    const r = await listTenantSupportSessions();
    if (r.status === 200) setSessions(r.data.sessions);
    else setError(t('staff.login.title'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function end(id: string) {
    const r = await endSupportSessionByTenant(id);
    if (r.status !== 204) return setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error'));
    setNotice(t('staff.support.ended'));
    await load();
  }

  return (
    <section className="kv-team" data-screen-code="P26">
      <div className="kv-team-head">
        <div>
          <h1>{t('staff.support.title')}</h1>
          <p className="kv-muted">{t('staff.support.subtitle')}</p>
        </div>
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? (
        <p role="alert">
          {error} <a href="/entrar">{t('staff.login.submit')}</a>
        </p>
      ) : null}
      {sessions && sessions.length === 0 ? <p className="kv-muted">{t('staff.support.none')}</p> : null}
      {sessions && sessions.length > 0 ? (
        <table className="kv-table">
          <thead>
            <tr>
              <th scope="col">{t('staff.support.agent')}</th>
              <th scope="col">{t('staff.support.justification')}</th>
              <th scope="col">{t('staff.support.period')}</th>
              <th scope="col">{t('staff.support.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((s) => {
              const open = !s.ended_at && new Date(s.expires_at).getTime() > Date.now();
              return (
                <tr key={s.support_session_id}>
                  <td>
                    <span className="kv-cell-text">
                      <strong>{s.agent_name}</strong>
                      {open ? (
                        <span className="kv-badge" data-status="pending">
                          {t('staff.support.active')}
                        </span>
                      ) : (
                        <small>{s.end_reason ? t(`staff.support.reasons.${s.end_reason}`) : ''}</small>
                      )}
                    </span>
                  </td>
                  <td>{s.justification}</td>
                  <td>
                    {fmt(s.started_at)} – {fmt(s.ended_at ?? s.expires_at)}
                  </td>
                  <td>
                    <details>
                      <summary>{t('staff.support.actions_count', { count: s.actions.length })}</summary>
                      <ul className="kv-plain">
                        {s.actions.map((a) => (
                          <li key={`${a.action}-${a.occurred_at}`}>
                            {fmt(a.occurred_at)} · {a.action} · {a.result}
                          </li>
                        ))}
                      </ul>
                    </details>
                    <a href="/settings/audit?suporte=1">{t('staff.support.see_trail')}</a>
                    {open ? (
                      <button type="button" className="kv-link-button" onClick={() => void end(s.support_session_id)}>
                        {t('staff.support.end')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

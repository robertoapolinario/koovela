import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { getActiveSupportSession, type GetActiveSupportSession200 } from '@koovela/sdk/identity';

/**
 * Faixa de aviso de sessão de suporte (spec 003, T076; REQ-IDN-062): visível em todo o painel
 * enquanto houver sessão aberta no tenant; consulta a cada 30 s e quando a aba volta ao foco.
 */
export const POLL_MS = 30_000;
const fmt = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export function SupportBanner() {
  const [session, setSession] = useState<GetActiveSupportSession200['session']>(null);
  useEffect(() => {
    let alive = true;
    const check = () =>
      void getActiveSupportSession()
        .then((r) => alive && setSession(r.status === 200 ? r.data.session : null))
        .catch(() => undefined);
    check();
    const id = setInterval(check, POLL_MS);
    const onFocus = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('focus', onFocus);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('focus', onFocus);
    };
  }, []);
  if (!session) return null;
  return (
    <div className="kv-support-banner" role="status" data-testid="support-banner">
      <span>
        {t('staff.support.banner', { name: session.agent_name, until: fmt(session.expires_at) })} {session.read_only ? t('staff.support.banner_read_only') : null}
      </span>
      <a href="/settings/support-sessions">{t('staff.support.see')}</a>
    </div>
  );
}

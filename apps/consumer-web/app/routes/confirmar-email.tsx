import { useEffect, useState } from 'react';
import { data, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { confirmEmail } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';
import { isAppHost } from '../host.ts';
import type { Route } from './+types/confirmar-email';

/** Abertura do link de confirmação de e-mail (spec 003, T035): uso único, 24 h. */
export function loader({ request }: Route.LoaderArgs) {
  if (!isAppHost(request)) throw data(null, { status: 404 });
  return null;
}

export const meta = () => [{ title: `${t('auth.stage2.confirm_title')} · Koovela`, name: 'referrer', content: 'no-referrer' }];

export default function ConfirmarEmail() {
  const [params] = useSearchParams();
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  useEffect(() => {
    const token = params.get('token') ?? '';
    // O token sai da barra de endereço antes de qualquer outra requisição.
    window.history.replaceState(null, '', '/confirmar-email');
    void confirmEmail({ token }).then((r) => setState(r.status === 200 ? 'ok' : 'error'));
  }, [params]);
  return (
    <div className="kv-auth" data-screen-code="W12-confirm">
      <header className="kv-auth-nav">
        <a href="/">
          <img src={logo} alt={t('shell.brand')} />
        </a>
      </header>
      <main id="conteudo" className="kv-auth-main">
        <section className="kv-auth-card">
          <h1>{t('auth.stage2.confirm_title')}</h1>
          <p role="status" data-testid="confirm-state">
            {state === 'loading' ? t('auth.stage2.confirm_loading') : state === 'ok' ? t('auth.stage2.confirm_ok') : t('auth.stage2.confirm_error')}
          </p>
          {state === 'ok' ? <a href="/perfil/etapa-2">{t('auth.stage2.title')}</a> : null}
        </section>
      </main>
    </div>
  );
}

import { useCallback, useState } from 'react';
import { t } from '@koovela/i18n';
import { AuthCard, Button, Field, Turnstile } from '@koovela/ui-web';
import { signupStaff } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/**
 * Criar a própria conta de equipe (spec 003, correção de 2026-11-29, T101; REQ-IDN-082): nome e e-mail
 * da O01 (Figma 9:2, parte da conta) mais a senha forte, sem protótipo próprio
 * (docs/design/telas-sem-prototipo-003.md). A resposta é sempre "confira seu e-mail", com ou sem conta;
 * o Turnstile aparece quando a API pede (REQ-IDN-011).
 */
export const meta = () => [{ title: `${t('staff.signup.title')} · Koovela` }];

const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '1x00000000000000000000AA';
type Problem = { code?: string; detail?: string };

export default function CriarConta() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState<string>();
  const [needsTurnstile, setNeedsTurnstile] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const onToken = useCallback((x: string) => setToken(x), []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await signupStaff({ email: email.trim(), display_name: name.trim(), password, ...(token ? { turnstile_token: token } : {}) });
      if (r.status === 202) return setSent(true);
      const p = r.data as Problem | undefined;
      if (p?.code === 'identity.turnstile_required') return setNeedsTurnstile(true);
      setError(p?.detail ?? t('staff.signup.error'));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <AuthCard code="O01-account" logo={logo} title={t('staff.signup.sent_title')}>
        <p role="status">{t('staff.signup.sent', { email: email.trim() })}</p>
      </AuthCard>
    );
  }
  return (
    <AuthCard code="O01-account" logo={logo} title={t('staff.signup.title')} subtitle={t('staff.signup.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        <Field label={t('staff.signup.name')} name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        <Field label={t('staff.signup.email')} name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label={t('staff.invite.password')} name="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="pw-hint" />
        <p id="pw-hint" className="kv-auth-terms">
          {t('staff.invite.password_hint')}
        </p>
        {needsTurnstile ? <Turnstile siteKey={TURNSTILE_SITE_KEY} onToken={onToken} /> : null}
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || !name.trim() || !email.trim() || !password || (needsTurnstile && !token)}>
          {t('staff.signup.submit')}
        </Button>
        <p className="kv-auth-terms">
          {t('staff.signup.have_account')}{' '}
          <a href="/entrar">{t('staff.invite.login')}</a>
        </p>
      </form>
    </AuthCard>
  );
}

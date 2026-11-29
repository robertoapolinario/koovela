import { useState } from 'react';
import { t } from '@koovela/i18n';
import { AuthCard, Button, Field, passkeyLogin, StepView, useFinish, type Step } from '@koovela/ui-web';
import { staffLogin } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/**
 * Entrar no painel (spec 003, T056; REQ-IDN-020/021): e-mail e senha, depois o segundo fator
 * obrigatório (ou o cadastro dele). Passkey entra direto (vale como os dois fatores). Montada com os
 * componentes do protótipo no cartão de entrada da W05 (Figma 47:191).
 */
export const meta = () => [{ title: `${t('staff.login.title')} · Koovela` }];

export default function Entrar() {
  const [step, setStep] = useState<Step>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const finish = useFinish(setStep, '/', '/onboarding/o01');
  if (step) return <StepView step={step} setStep={setStep} surface="tenant_web" logo={logo} code="W05-staff" />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await staffLogin({ email: email.trim(), password, surface: 'tenant_web' });
      if (r.status !== 200) return setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error'));
      setStep(r.data.enrollment_required ? { kind: 'enroll', challengeId: r.data.mfa_challenge_id } : { kind: 'mfa', challengeId: r.data.mfa_challenge_id, methods: r.data.methods });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard code="W05-staff-login" logo={logo} title={t('staff.login.title')} subtitle={t('staff.login.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        <Field label={t('staff.login.email')} name="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label={t('staff.login.password')} name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || !email || !password}>
          {t('staff.login.submit')}
        </Button>
        <Button type="button" variant="secondary" onClick={() => void passkeyLogin('tenant_web').then((r) => (r.ok ? finish(r.data) : setError(r.error))).catch(() => setError(t('staff.login.error')))}>
          {t('staff.login.passkey')}
        </Button>
        <p className="kv-auth-terms">{t('staff.login.forgot')}</p>
        <p className="kv-auth-terms">
          {t('staff.signup.no_account')} <a href="/criar-conta">{t('staff.signup.title')}</a>
        </p>
      </form>
    </AuthCard>
  );
}

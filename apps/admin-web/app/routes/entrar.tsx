import { useState } from 'react';
import { t } from '@koovela/i18n';
import { AuthCard, Button, Field, passkeyLogin, StepView, useFinish, type Step } from '@koovela/ui-web';
import { staffLogin } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/**
 * Entrar no back-office (spec 003, T067; REQ-IDN-021/028): e-mail e senha da conta da Gestão e
 * segundo fator obrigatório, atrás do Cloudflare Access. Componentes do protótipo (Campo 3:33,
 * Botão 3:19) no cartão de entrada da W05 (Figma 47:191).
 */
export const meta = () => [{ title: `${t('admin.login.title')} · Koovela` }];

export default function Entrar() {
  const [step, setStep] = useState<Step>();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const finish = useFinish(setStep);
  if (step) return <StepView step={step} setStep={setStep} surface="admin_web" logo={logo} code="G-admin" />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await staffLogin({ email: email.trim(), password, surface: 'admin_web' });
      if (r.status !== 200) return setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error'));
      setStep(r.data.enrollment_required ? { kind: 'enroll', challengeId: r.data.mfa_challenge_id } : { kind: 'mfa', challengeId: r.data.mfa_challenge_id, methods: r.data.methods });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard code="G-admin-login" logo={logo} title={t('admin.login.title')} subtitle={t('admin.login.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        <Field label={t('staff.login.email')} name="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label={t('staff.login.password')} name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || !email || !password}>
          {t('staff.login.submit')}
        </Button>
        <Button type="button" variant="secondary" onClick={() => void passkeyLogin('admin_web').then((r) => (r.ok ? finish(r.data) : setError(r.error))).catch(() => setError(t('staff.login.error')))}>
          {t('staff.login.passkey')}
        </Button>
      </form>
    </AuthCard>
  );
}

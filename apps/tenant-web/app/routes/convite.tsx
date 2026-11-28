import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { AuthCard, Button, Field, StepView, type Step } from '@koovela/ui-web';
import { acceptInvitation } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/**
 * Aceite de convite (spec 003, T056; REQ-IDN-007/024): conta nova define nome e senha e cadastra o
 * segundo fator em seguida; quem já tem conta só confirma e entra. Componentes do protótipo no
 * cartão de entrada da W05 (Figma 47:191).
 */
export const meta = () => [{ title: `${t('staff.invite.title')} · Koovela` }];

export default function Convite() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [step, setStep] = useState<Step>();
  const [existing, setExisting] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (step) return <StepView step={step} setStep={setStep} surface="tenant_web" logo={logo} code="W05-staff" />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await acceptInvitation(token, { display_name: name.trim(), password, surface: 'tenant_web' });
      if (r.status !== 200) return setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error'));
      if (r.data.enrollment_required && r.data.mfa_challenge_id) return setStep({ kind: 'enroll', challengeId: r.data.mfa_challenge_id });
      setExisting(true);
    } finally {
      setBusy(false);
    }
  }

  if (existing) {
    return (
      <AuthCard code="W05-staff-invite" logo={logo} title={t('staff.invite.title')}>
        <p role="status">{t('staff.invite.existing')}</p>
        <a className="kv-button" href="/entrar">
          {t('staff.invite.login')}
        </a>
      </AuthCard>
    );
  }
  return (
    <AuthCard code="W05-staff-invite" logo={logo} title={t('staff.invite.title')} subtitle={t('staff.invite.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        <Field label={t('staff.invite.name')} name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        <Field label={t('staff.invite.password')} name="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="pw-hint" />
        <p id="pw-hint" className="kv-auth-terms">
          {t('staff.invite.password_hint')}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || !token}>
          {t('staff.invite.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

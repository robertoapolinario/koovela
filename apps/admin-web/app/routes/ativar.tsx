import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { AuthCard, Button, Field, StepView, type Step } from '@koovela/ui-web';
import { activatePlatformAdmin } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/** Ativação da conta da Gestão (spec 003, T067): senha forte e, em seguida, o cadastro do segundo fator. */
export const meta = () => [{ title: `${t('admin.activate.title')} · Koovela` }];

export default function Ativar() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [step, setStep] = useState<Step>();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (step) return <StepView step={step} setStep={setStep} surface="admin_web" logo={logo} code="G-admin" />;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await activatePlatformAdmin({ token, password });
      if (r.status !== 200) return setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error'));
      setStep({ kind: 'enroll', challengeId: r.data.mfa_challenge_id });
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard code="G-admin-activate" logo={logo} title={t('admin.activate.title')} subtitle={t('admin.activate.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        <Field label={t('staff.invite.password')} name="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="pw-hint" />
        <p id="pw-hint" className="kv-auth-terms">
          {t('staff.invite.password_hint')}
        </p>
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || !token || !password}>
          {t('admin.activate.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

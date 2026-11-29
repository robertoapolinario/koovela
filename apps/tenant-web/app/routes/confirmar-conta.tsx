import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { AuthCard, StepView, type Step } from '@koovela/ui-web';
import { confirmStaffSignup } from '@koovela/sdk/identity';
import logo from '../assets/logo.png';

/**
 * Confirmação do e-mail do cadastro (spec 003, correção de 2026-11-29, T101; REQ-IDN-082): o link do
 * e-mail cria a conta e abre o cadastro obrigatório do segundo fator; sem protótipo próprio
 * (docs/design/telas-sem-prototipo-003.md). Depois, sem tenant, segue para o onboarding (REQ-IDN-083).
 */
export const meta = () => [{ title: `${t('staff.signup.confirm_title')} · Koovela` }];

export default function ConfirmarConta() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [step, setStep] = useState<Step>();
  const [error, setError] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void confirmStaffSignup({ token, surface: 'tenant_web' }).then((r) =>
      r.status === 200 ? setStep({ kind: 'enroll', challengeId: r.data.mfa_challenge_id }) : setError((r.data as { detail?: string } | undefined)?.detail ?? t('staff.signup.invalid')),
    );
  }, [token]);
  if (step) return <StepView step={step} setStep={setStep} surface="tenant_web" logo={logo} code="O01-account" />;
  return (
    <AuthCard code="O01-account" logo={logo} title={t('staff.signup.confirm_title')}>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <a className="kv-button" href="/criar-conta">
            {t('staff.signup.again')}
          </a>
        </>
      ) : (
        <p role="status">{t('staff.signup.confirming')}</p>
      )}
    </AuthCard>
  );
}

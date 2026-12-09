import { useEffect, useState } from 'react';
import { data, useNavigate, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { getConsumerProfile, updateConsumerProfile } from '@koovela/sdk/identity';
import arrowLeft from '../assets/arrow-left.svg';
import lock from '../assets/lock.svg';
import logo from '../assets/logo.png';
import { isAppHost, safeBackTarget } from '../host.ts';
import type { Route } from './+types/etapa-2';

/**
 * W12 · Cadastro etapa 2 (Figma 48:750; spec 003 US2): e-mail, CPF e data de nascimento quando a ação
 * pede (`identity.stage2_required` com `return_to`, em `volta`). CPF e nascimento gravados ficam
 * travados; o e-mail vale depois do link. O resumo do agendamento e as etapas do checkout da tela são
 * das specs 009/012; as preferências de notificação, da 011.
 */
export function loader({ request }: Route.LoaderArgs) {
  if (!isAppHost(request)) throw data(null, { status: 404 });
  return null;
}

export const meta = () => [{ title: `${t('auth.stage2.title')} · Koovela` }];

type Problem = { code?: string; detail?: string };
const maskCpf = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6, 9)].filter(Boolean).join('.') + (d.length > 9 ? `-${d.slice(9)}` : '');
};

export default function Etapa2() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const back = params.get('volta');
  const [email, setEmail] = useState('');
  const [cpf, setCpf] = useState('');
  const [cpfLocked, setCpfLocked] = useState<string | null>(null);
  const [birth, setBirth] = useState('');
  const [birthLocked, setBirthLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [cpfError, setCpfError] = useState<string>();
  const [pending, setPending] = useState<string>();

  useEffect(() => {
    void getConsumerProfile().then((r) => {
      if (r.status === 401) {
        const nextBack = back ? `/perfil/etapa-2?volta=${encodeURIComponent(back)}` : '/perfil/etapa-2';
        return void navigate(`/entrar?modo=login&volta=${encodeURIComponent(nextBack)}`, { replace: true });
      }
      if (r.status !== 200) return;
      if (r.data.email) setEmail(r.data.email);
      if (r.data.cpf_masked) setCpfLocked(r.data.cpf_masked);
      if (r.data.birth_date) {
        setBirth(r.data.birth_date);
        setBirthLocked(true);
      }
    });
  }, [navigate, back]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const digits = cpf.replace(/\D/g, '');
    if (!cpfLocked && digits.length !== 11) return setCpfError(t('auth.stage2.cpf_invalid'));
    setCpfError(undefined);
    setBusy(true);
    setError(undefined);
    try {
      const r = await updateConsumerProfile({ email: email.trim(), ...(cpfLocked ? {} : { cpf: digits }), ...(birthLocked || !birth ? {} : { birth_date: birth }) });
      if (r.status !== 200) return setError((r.data as Problem).detail ?? t('auth.otp.error'));
      if (r.data.profile_stage === 2) {
        const target = safeBackTarget(back, window.location);
        if (target?.external) return void window.location.assign(target.url);
        return void navigate(target?.url ?? '/profile', { replace: true });
      }
      if (r.data.cpf_masked) setCpfLocked(r.data.cpf_masked);
      if (r.data.birth_date) setBirthLocked(true);
      if (!r.data.email_verified && r.data.email) setPending(r.data.email);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kv-auth" data-screen-code="W12">
      <header className="kv-auth-nav">
        <a href="/">
          <img src={logo} alt={t('shell.brand')} />
        </a>
      </header>
      <main id="conteudo" className="kv-stage2">
        <button type="button" className="kv-back" onClick={() => void navigate(-1)}>
          <img src={arrowLeft} alt="" width={18} height={18} />
          {t('auth.stage2.back')}
        </button>
        <form className="kv-stage2-form" onSubmit={save} noValidate>
          <h1>{t('auth.stage2.title')}</h1>
          <p className="kv-info">
            <img src={lock} alt="" width={18} height={18} />
            {t('auth.stage2.subtitle')}
          </p>
          <div className="kv-stage2-grid">
            <Field label={t('auth.stage2.email')} name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Field label={t('auth.stage2.cpf')} name="cpf" inputMode="numeric" value={cpfLocked ?? cpf} readOnly={Boolean(cpfLocked)} onChange={(e) => setCpf(maskCpf(e.target.value))} error={cpfError} />
            <Field label={t('auth.stage2.birth_date')} name="birth_date" type="date" autoComplete="bday" value={birth} readOnly={birthLocked} onChange={(e) => setBirth(e.target.value)} />
          </div>
          {pending ? (
            <p role="status" data-testid="email-pending">
              {t('auth.stage2.email_pending', { email: pending })}
            </p>
          ) : null}
          {error ? <p role="alert">{error}</p> : null}
          <div className="kv-stage2-actions">
            <Button type="submit" loading={busy} disabled={busy}>
              {t('auth.stage2.save')}
            </Button>
          </div>
        </form>
      </main>
    </div>
  );
}

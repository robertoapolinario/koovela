import { useEffect, useRef, useState } from 'react';
import { data, useNavigate, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { Button, Field, OtpField, Turnstile as TurnstileWidget } from '@koovela/ui-web';
import { getOtpDelivery, requestOtp, verifyOtp } from '@koovela/sdk/identity';
import { formatCountdown, hidePhone, maskPhone, RESEND_SECONDS, SUPPORT_POLL_MS, toE164 } from '@koovela/sdk/otp';
import logo from '../assets/logo.png';
import { isAppHost, safeBackTarget } from '../host.ts';
import type { Route } from './+types/entrar';

/**
 * W05 · Entrar e cadastro etapa 1 (OTP) (Figma 47:182; spec 003 US1): nome (só no cadastro) e celular,
 * código de 6 dígitos, "reenviar" só depois de 60 s, contato do suporte depois de 3 falhas de entrega
 * e Turnstile quando a API pedir. A sessão vira cookie HttpOnly pelo gateway; volta à origem (`volta`).
 */
export function loader({ request }: Route.LoaderArgs) {
  if (!isAppHost(request)) throw data(null, { status: 404 });
  return null;
}

export const meta = () => [{ title: `${t('auth.otp.title_login')} · Koovela` }];

type Problem = { code?: string; detail?: string };
const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || '1x00000000000000000000AA';
const Turnstile = ({ onToken }: { readonly onToken: (token: string) => void }) => <TurnstileWidget siteKey={TURNSTILE_SITE_KEY} onToken={onToken} />;

export default function Entrar() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const signup = params.get('modo') !== 'login';
  const back = params.get('volta');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<string>();
  const [code, setCode] = useState('');
  const [left, setLeft] = useState(0);
  const [deadline, setDeadline] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldError, setFieldError] = useState<{ name?: string; phone?: string }>({});
  const [needsTurnstile, setNeedsTurnstile] = useState(false);
  const [support, setSupport] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // O que a pessoa digitou antes da hidratação fica só no DOM: traz para o estado ao montar, senão o
  // nome some no envio ("Informe seu nome") e o código nunca é pedido.
  useEffect(() => {
    const field = (n: string) => (formRef.current?.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '';
    const typedName = field('name');
    const typedPhone = field('phone');
    if (typedName) setName((cur) => cur || typedName);
    if (typedPhone) setPhone((cur) => cur || maskPhone(typedPhone));
  }, []);

  // Contagem a partir de um prazo absoluto (aba em segundo plano atrasa timers, não o relógio).
  useEffect(() => {
    if (!deadline) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [deadline]);

  useEffect(() => {
    if (!challenge) return;
    const id = setInterval(() => {
      void getOtpDelivery(challenge).then((r) => {
        if (r.status === 200 && r.data.show_support_contact) setSupport(true);
      });
    }, SUPPORT_POLL_MS);
    return () => clearInterval(id);
  }, [challenge]);

  async function send(token?: string) {
    const e164 = toE164(phone);
    const errs = { ...(signup && !name.trim() ? { name: t('auth.otp.name_required') } : {}), ...(!e164 ? { phone: t('auth.otp.phone_invalid') } : {}) };
    setFieldError(errs);
    if (!e164 || Object.keys(errs).length) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await requestOtp({ phone: e164, ...(signup ? { name: name.trim() } : {}), ...(token ? { turnstile_token: token } : {}) });
      if (r.status === 202) {
        setChallenge(r.data.challenge_id);
        setCode('');
        setDeadline(Date.now() + (r.data.resend_after_seconds ?? RESEND_SECONDS) * 1000);
        setLeft(r.data.resend_after_seconds ?? RESEND_SECONDS);
        setNeedsTurnstile(false);
        return;
      }
      const p = r.data as Problem;
      if (p.code === 'identity.turnstile_required') setNeedsTurnstile(true);
      setError(p.detail ?? t('auth.otp.error'));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!challenge) return void send();
    if (code.length !== 6) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await verifyOtp({ challenge_id: challenge, code, surface: 'consumer_web' });
      if (r.status === 200) {
        const target = safeBackTarget(back, window.location);
        if (target?.external) return void window.location.assign(target.url);
        return void navigate(target?.url ?? '/appointments', { replace: true });
      }
      setError((r.data as Problem).detail ?? t('auth.otp.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kv-auth" data-screen-code="W05">
      <header className="kv-auth-nav">
        <a href="/">
          <img src={logo} alt={t('shell.brand')} />
        </a>
      </header>
      <main id="conteudo" className="kv-auth-main">
        <form ref={formRef} className="kv-auth-card" onSubmit={verify} noValidate>
          {signup ? <p className="kv-auth-step">{t('auth.otp.step')}</p> : null}
          <h1>{t(signup ? 'auth.otp.title' : 'auth.otp.title_login')}</h1>
          <p className="kv-auth-sub">{t(signup ? 'auth.otp.subtitle' : 'auth.otp.subtitle_login')}</p>
          {signup ? <Field label={t('auth.otp.name')} name="name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError.name} /> : null}
          <Field
            label={t('auth.otp.phone')}
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            placeholder={t('auth.otp.phone_placeholder')}
            value={phone}
            readOnly={Boolean(challenge)}
            onChange={(e) => setPhone(maskPhone(e.target.value))}
            error={fieldError.phone}
          />
          {challenge ? (
            <div className="kv-otp">
              <p>{t('auth.otp.sent_to', { phone: hidePhone(phone) })}</p>
              <OtpField value={code} onChange={setCode} />
              <div className="kv-otp-row">
                {left > 0 ? (
                  <span aria-live="polite" data-testid="resend-countdown">
                    {t('auth.otp.resend_in', { time: formatCountdown(left) })}
                  </span>
                ) : (
                  <button type="button" className="kv-link-button" onClick={() => void send()} disabled={busy}>
                    {t('auth.otp.resend')}
                  </button>
                )}
                <button
                  type="button"
                  className="kv-link-button"
                  onClick={() => {
                    setChallenge(undefined);
                    setSupport(false);
                  }}
                >
                  {t('auth.otp.change_phone')}
                </button>
              </div>
              {support ? (
                <p role="status" data-testid="support-contact">
                  {t('auth.otp.support')}
                </p>
              ) : null}
            </div>
          ) : null}
          {needsTurnstile ? <Turnstile onToken={(tk) => void send(tk)} /> : null}
          {error ? <p role="alert">{error}</p> : null}
          <Button type="submit" loading={busy} disabled={busy || (Boolean(challenge) && code.length !== 6)}>
            {challenge ? t('auth.otp.verify') : t('auth.otp.send')}
          </Button>
          <p className="kv-auth-terms">{t('auth.otp.terms')}</p>
        </form>
      </main>
    </div>
  );
}

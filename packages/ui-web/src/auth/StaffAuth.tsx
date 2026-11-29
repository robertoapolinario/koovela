import { startAuthentication, startRegistration, type AuthenticationResponseJSON, type RegistrationResponseJSON } from '@simplewebauthn/browser';
import QRCode from 'qrcode';
import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { OtpField } from '../components/OtpField.tsx';
import { confirmTotpEnrollment, passkeyOptions, passkeyVerify, staffMfa, startTotpEnrollment, switchTenant } from '@koovela/sdk/identity';

/**
 * Etapas da entrada da equipe e da Gestão (spec 003, T056/T067): segundo fator (TOTP, código de
 * recuperação ou passkey), cadastro obrigatório do fator, códigos de recuperação (mostrados uma vez) e
 * escolha do estabelecimento. Telas montadas com os componentes do protótipo (Figma 01 · Fundamentos e
 * Componentes: Logo 2:220, Campo 3:33, Botão 3:19) no cartão de entrada da W05 (47:191). A sessão
 * vira cookie HttpOnly pelo gateway. Usado pelo painel (`tenant_web`) e pelo back-office (`admin_web`).
 */
type Problem = { detail?: string };
type Session = { tenants?: { tenant_id: string; roles: string[] }[]; active_tenant_id?: string | null; recovery_codes?: string[] };
export type Step =
  | { kind: 'mfa'; challengeId: string; methods: string[] }
  | { kind: 'enroll'; challengeId: string }
  | { kind: 'recovery'; codes: string[]; session: Session }
  | { kind: 'tenant'; tenants: { tenant_id: string; roles: string[] }[] };

export type StaffSurface = 'tenant_web' | 'admin_web';
const problem = (r: { data: unknown }) => (r.data as Problem | undefined)?.detail ?? t('staff.login.error');

export function AuthCard({ code, title, subtitle, logo, children }: { readonly code: string; readonly title: string; readonly subtitle?: string; readonly logo: string; readonly children: ReactNode }) {
  return (
    <div className="kv-auth" data-screen-code={code}>
      <header className="kv-auth-nav">
        <img src={logo} alt={t('shell.brand')} />
      </header>
      <main id="conteudo" className="kv-auth-main">
        <section className="kv-auth-card">
          <h1>{title}</h1>
          {subtitle ? <p className="kv-auth-sub">{subtitle}</p> : null}
          {children}
        </section>
      </main>
    </div>
  );
}

/** Depois da sessão: códigos de recuperação (se vieram), escolha do tenant (se vários) e o painel. */
export function useFinish(setStep: (s: Step) => void, home = '/', noTenantHome?: string) {
  const navigate = useNavigate();
  return (s: Session) => {
    if (s.recovery_codes?.length) return setStep({ kind: 'recovery', codes: s.recovery_codes, session: { ...s, recovery_codes: [] } });
    if (!s.active_tenant_id && (s.tenants?.length ?? 0) > 1) return setStep({ kind: 'tenant', tenants: s.tenants ?? [] });
    // Equipe sem nenhum tenant (conta criada pela própria pessoa, REQ-IDN-083): segue para o onboarding da 005.
    if (!s.active_tenant_id && s.tenants && s.tenants.length === 0 && noTenantHome) return void navigate(noTenantHome, { replace: true });
    void navigate(home, { replace: true });
  };
}

export async function passkeyLogin(surface: StaffSurface): Promise<{ ok: true; data: Session } | { ok: false; error: string }> {
  const o = await passkeyOptions({ purpose: 'authenticate', surface });
  if (o.status !== 200) return { ok: false, error: problem(o) };
  const assertion: AuthenticationResponseJSON = await startAuthentication({ optionsJSON: o.data.options as never });
  const v = await passkeyVerify({ mfa_challenge_id: o.data.mfa_challenge_id, authentication: assertion as never });
  return v.status === 200 ? { ok: true, data: v.data as Session } : { ok: false, error: problem(v) };
}

export interface FlowProps {
  readonly surface: StaffSurface;
  readonly logo: string;
  /** Prefixo do código das telas (ex.: `W05-staff`, `G-admin`). */
  readonly code: string;
}

export function StepView({ step, setStep, surface, logo, code }: FlowProps & { readonly step: Step; readonly setStep: (s: Step) => void }) {
  const finish = useFinish(setStep, '/', surface === 'admin_web' ? undefined : '/onboarding/o01');
  const p = { surface, logo, code };
  if (step.kind === 'mfa') return <MfaStep {...p} step={step} onDone={finish} />;
  if (step.kind === 'enroll') return <EnrollStep {...p} challengeId={step.challengeId} onDone={finish} />;
  if (step.kind === 'recovery') return <RecoveryStep {...p} codes={step.codes} onDone={() => finish(step.session)} />;
  return <TenantStep {...p} tenants={step.tenants} />;
}

function MfaStep({ step, onDone, surface, logo, code: screen }: FlowProps & { readonly step: Extract<Step, { kind: 'mfa' }>; readonly onDone: (s: Session) => void }) {
  const [mode, setMode] = useState<'totp' | 'recovery_code'>(step.methods.includes('totp') ? 'totp' : 'recovery_code');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await staffMfa({ mfa_challenge_id: step.challengeId, method: mode, code: code.trim() });
      if (r.status === 200) return onDone(r.data as Session);
      setError(problem(r));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard code={`${screen}-mfa`} logo={logo} title={t('staff.mfa.title')} subtitle={t('staff.mfa.subtitle')}>
      <form className="kv-stack" onSubmit={submit} noValidate>
        {mode === 'totp' ? <OtpField value={code} onChange={setCode} /> : <Field label={t('staff.mfa.recovery')} name="recovery" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />}
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || (mode === 'totp' && code.length !== 6)}>
          {t('staff.mfa.submit')}
        </Button>
        <button type="button" className="kv-link-button" onClick={() => { setMode(mode === 'totp' ? 'recovery_code' : 'totp'); setCode(''); }}>
          {mode === 'totp' ? t('staff.mfa.use_recovery') : t('staff.mfa.use_totp')}
        </button>
        {step.methods.includes('passkey') ? (
          <button type="button" className="kv-link-button" onClick={() => void passkeyLogin(surface).then((r) => (r.ok ? onDone(r.data) : setError(r.error)))}>
            {t('staff.mfa.use_passkey')}
          </button>
        ) : null}
      </form>
    </AuthCard>
  );
}

function EnrollStep({ challengeId, onDone, surface, logo, code: screen }: FlowProps & { readonly challengeId: string; readonly onDone: (s: Session) => void }) {
  const [secret, setSecret] = useState<{ secret: string; uri: string; qr: string }>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void startTotpEnrollment({ mfa_challenge_id: challengeId }).then(async (r) => {
      if (r.status !== 200) return setError(problem(r));
      setSecret({ secret: r.data.secret, uri: r.data.otpauth_uri, qr: await QRCode.toDataURL(r.data.otpauth_uri, { margin: 1, width: 192 }) });
    });
  }, [challengeId]);
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await confirmTotpEnrollment({ mfa_challenge_id: challengeId, code });
      if (r.status === 200) return onDone(r.data as Session);
      setError(problem(r));
    } finally {
      setBusy(false);
    }
  }
  async function passkey() {
    setError(undefined);
    const o = await passkeyOptions({ purpose: 'register', mfa_challenge_id: challengeId, surface });
    if (o.status !== 200) return setError(problem(o));
    try {
      const reg: RegistrationResponseJSON = await startRegistration({ optionsJSON: o.data.options as never });
      const v = await passkeyVerify({ mfa_challenge_id: challengeId, registration: reg as never, name: 'Passkey do navegador' });
      if (v.status === 200) return onDone(v.data as Session);
      setError(problem(v));
    } catch {
      setError(t('staff.login.error'));
    }
  }
  return (
    <AuthCard code={`${screen}-enroll`} logo={logo} title={t('staff.enroll.title')} subtitle={t('staff.enroll.subtitle')}>
      <form className="kv-stack" onSubmit={confirm} noValidate>
        <h2 className="kv-auth-h2">{t('staff.enroll.totp')}</h2>
        <p className="kv-auth-sub">{t('staff.enroll.totp_hint')}</p>
        {secret ? (
          <div className="kv-enroll">
            <img src={secret.qr} alt={t('staff.enroll.qr')} width={192} height={192} />
            <p>
              {t('staff.enroll.secret')}: <code data-testid="totp-secret">{secret.secret}</code>
            </p>
            <a href={secret.uri}>{t('staff.enroll.open_app')}</a>
          </div>
        ) : null}
        <OtpField value={code} onChange={setCode} />
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" loading={busy} disabled={busy || code.length !== 6}>
          {t('staff.enroll.confirm')}
        </Button>
        <Button type="button" variant="secondary" onClick={() => void passkey()}>
          {t('staff.enroll.passkey')}
        </Button>
      </form>
    </AuthCard>
  );
}

function RecoveryStep({ codes, onDone, logo, code: screen }: FlowProps & { readonly codes: string[]; readonly onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <AuthCard code={`${screen}-recovery`} logo={logo} title={t('staff.recovery.title')} subtitle={t('staff.recovery.subtitle')}>
      <ol className="kv-codes" data-testid="recovery-codes">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <Button type="button" variant="secondary" onClick={() => void navigator.clipboard?.writeText(codes.join('\n')).then(() => setCopied(true))}>
        {t('staff.recovery.copy')}
      </Button>
      {copied ? <p role="status">{t('staff.recovery.copied')}</p> : null}
      <Button type="button" onClick={onDone}>
        {t('staff.recovery.done')}
      </Button>
    </AuthCard>
  );
}

function TenantStep({ tenants, logo, code: screen }: FlowProps & { readonly tenants: { tenant_id: string; roles: string[] }[] }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  return (
    <AuthCard code={`${screen}-tenant`} logo={logo} title={t('staff.tenant.title')} subtitle={t('staff.tenant.subtitle')}>
      <ul className="kv-stack kv-plain">
        {tenants.map((tn) => (
          <li key={tn.tenant_id}>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void switchTenant({ tenant_id: tn.tenant_id }).then((r) => (r.status === 200 ? navigate('/', { replace: true }) : setError(problem(r))))
              }
            >
              {tn.roles.map((r) => t(`staff.roles.${r}`)).join(' · ')} · {tn.tenant_id.slice(0, 8)}
            </Button>
          </li>
        ))}
      </ul>
      {error ? <p role="alert">{error}</p> : null}
    </AuthCard>
  );
}

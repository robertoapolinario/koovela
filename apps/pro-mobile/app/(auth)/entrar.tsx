import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button, LinkButton, OtpInput, TextField } from '@koovela/ui-native';
import { confirmTotpEnrollment, passkeyOptions, passkeyVerify, staffLogin, staffMfa, startTotpEnrollment, switchTenant } from '@koovela/sdk/identity';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { Passkey } from 'react-native-passkey';
import { SafeAreaView } from 'react-native-safe-area-context';
import { saveSession } from '../session';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * Entrada no app do colaborador (spec 003, T057; REQ-IDN-020/021): e-mail e senha, segundo fator
 * obrigatório (TOTP, código de recuperação ou passkey via `react-native-passkey`; passkey vale como os
 * dois fatores), cadastro do fator na primeira vez com os códigos de recuperação, e escolha do
 * estabelecimento. Montada com os componentes do protótipo (Campo 3:33, Botão 3:19) no layout da C02
 * (Figma 5:41). O refresh fica no `expo-secure-store`.
 */
const c = tokens.color;
type Session = { access_token?: string; refresh_token?: string; expires_in?: number; active_tenant_id?: string | null; tenants?: { tenant_id: string; roles: string[] }[]; recovery_codes?: string[] };
type Step = { kind: 'login' } | { kind: 'mfa'; id: string; methods: string[] } | { kind: 'enroll'; id: string } | { kind: 'recovery'; codes: string[]; next: Session } | { kind: 'tenant'; tenants: NonNullable<Session['tenants']> };
const problem = (r: { data: unknown }) => (r.data as { detail?: string } | undefined)?.detail ?? t('staff.login.error');

export default function Entrar() {
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'login' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [secret, setSecret] = useState<{ secret: string; uri: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function finish(s: Session) {
    await saveSession(s);
    if (s.recovery_codes?.length) return setStep({ kind: 'recovery', codes: s.recovery_codes, next: { ...s, recovery_codes: [] } });
    if (!s.active_tenant_id && (s.tenants?.length ?? 0) > 1) return setStep({ kind: 'tenant', tenants: s.tenants ?? [] });
    router.replace('/agenda');
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch {
      setError(t('staff.login.error'));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (step.kind !== 'enroll') return;
    void startTotpEnrollment({ mfa_challenge_id: step.id }).then((r) => (r.status === 200 ? setSecret({ secret: r.data.secret, uri: r.data.otpauth_uri }) : setError(problem(r))));
  }, [step]);

  const login = () =>
    run(async () => {
      const r = await staffLogin({ email: email.trim(), password, surface: 'pro_app' });
      if (r.status !== 200) return setError(problem(r));
      setCode('');
      setStep(r.data.enrollment_required ? { kind: 'enroll', id: r.data.mfa_challenge_id } : { kind: 'mfa', id: r.data.mfa_challenge_id, methods: r.data.methods });
    });

  const passkey = () =>
    run(async () => {
      const o = await passkeyOptions({ purpose: 'authenticate', surface: 'pro_app' });
      if (o.status !== 200) return setError(problem(o));
      const assertion = await Passkey.get(o.data.options as never);
      const v = await passkeyVerify({ mfa_challenge_id: o.data.mfa_challenge_id, authentication: assertion as never });
      if (v.status !== 200) return setError(problem(v));
      await finish(v.data as Session);
    });

  const verify = (id: string) =>
    run(async () => {
      const r = await staffMfa({ mfa_challenge_id: id, method: recovery ? 'recovery_code' : 'totp', code: code.trim() });
      if (r.status !== 200) return setError(problem(r));
      await finish(r.data as Session);
    });

  const confirm = (id: string) =>
    run(async () => {
      const r = await confirmTotpEnrollment({ mfa_challenge_id: id, code });
      if (r.status !== 200) return setError(problem(r));
      await finish(r.data as Session);
    });

  let title = t('staff.app.title');
  let subtitle = t('staff.app.subtitle');
  let body: React.ReactNode;
  if (step.kind === 'login') {
    body = (
      <>
        <TextField label={t('staff.login.email')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="username" testID="email" />
        <TextField label={t('staff.login.password')} value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" testID="password" />
        <Button label={t('staff.login.submit')} onPress={() => void login()} disabled={busy || !email || !password} testID="login" />
        <LinkButton label={t('staff.login.passkey')} onPress={() => void passkey()} testID="passkey" />
      </>
    );
  } else if (step.kind === 'mfa') {
    title = t('staff.mfa.title');
    subtitle = t('staff.mfa.subtitle');
    body = (
      <>
        {recovery ? <TextField label={t('staff.mfa.recovery')} value={code} onChangeText={setCode} autoCapitalize="none" testID="recovery" /> : <OtpInput value={code} onChange={setCode} />}
        <Button label={t('staff.mfa.submit')} onPress={() => void verify(step.id)} disabled={busy || (!recovery && code.length !== 6)} testID="verify" />
        <LinkButton label={recovery ? t('staff.mfa.use_totp') : t('staff.mfa.use_recovery')} onPress={() => { setRecovery(!recovery); setCode(''); }} testID="toggle-recovery" />
        {step.methods.includes('passkey') ? <LinkButton label={t('staff.mfa.use_passkey')} onPress={() => void passkey()} /> : null}
      </>
    );
  } else if (step.kind === 'enroll') {
    title = t('staff.enroll.title');
    subtitle = t('staff.enroll.subtitle');
    body = (
      <>
        <Text style={s.small}>{t('staff.enroll.totp_hint')}</Text>
        {secret ? (
          <View style={s.card}>
            <Text style={s.small}>{t('staff.enroll.secret')}</Text>
            <Text style={s.code} selectable testID="totp-secret">
              {secret.secret}
            </Text>
            <LinkButton label={t('staff.app.open_authenticator')} onPress={() => void Linking.openURL(secret.uri)} />
          </View>
        ) : null}
        <OtpInput value={code} onChange={setCode} />
        <Button label={t('staff.enroll.confirm')} onPress={() => void confirm(step.id)} disabled={busy || code.length !== 6} testID="confirm" />
      </>
    );
  } else if (step.kind === 'recovery') {
    title = t('staff.recovery.title');
    subtitle = t('staff.recovery.subtitle');
    body = (
      <>
        <View style={s.card} testID="recovery-codes">
          {step.codes.map((rc) => (
            <Text key={rc} style={s.code} selectable>
              {rc}
            </Text>
          ))}
        </View>
        <Button label={t('staff.recovery.done')} onPress={() => void finish(step.next)} testID="recovery-done" />
      </>
    );
  } else {
    title = t('staff.tenant.title');
    subtitle = t('staff.tenant.subtitle');
    body = step.tenants.map((tn) => (
      <Button
        key={tn.tenant_id}
        label={`${tn.roles.map((r) => t(`staff.roles.${r}`)).join(' · ')} · ${tn.tenant_id.slice(0, 8)}`}
        onPress={() =>
          void run(async () => {
            const r = await switchTenant({ tenant_id: tn.tenant_id });
            if (r.status !== 200) return setError(problem(r));
            await finish(r.data as Session);
          })
        }
      />
    ));
  }

  return (
    <SafeAreaView style={s.page} testID={`screen-staff-${step.kind}`}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={s.title}>
          {title}
        </Text>
        <Text style={s.subtitle}>{subtitle}</Text>
        {body}
        {error ? (
          <Text style={s.error} accessibilityRole="alert" testID="form-error">
            {error}
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 24, gap: 16 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 32, lineHeight: 37, letterSpacing: -1, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.secondary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderRadius: 20, padding: 16, gap: 8 },
  code: { fontFamily: fontFamilyFor(600), fontSize: 17, letterSpacing: 1, color: c.text.primary },
  error: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.feedback.error.DEFAULT },
});

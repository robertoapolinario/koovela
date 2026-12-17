import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button, LinkButton, OtpInput, TextField } from '@koovela/ui-native';
import { getOtpDelivery, requestOtp, verifyOtp } from '@koovela/sdk/identity';
import { formatCountdown, hidePhone, maskPhone, RESEND_SECONDS, SUPPORT_POLL_MS, toE164 } from '@koovela/sdk/otp';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import { arrowLeft } from '../../assets/auth/svg';
import { saveSession } from '../session';
import { Turnstile } from '../turnstile';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * C02 · Login e cadastro etapa 1 (OTP) (Figma 5:41; spec 003 US1): nome (só no cadastro) e celular,
 * código de 6 dígitos, "reenviar" só depois de 60 s, contato do suporte depois de 3 falhas de entrega
 * (estado de entrega do desafio) e Turnstile quando a API pedir. Ao entrar, volta à ação de origem.
 */
const c = tokens.color;
type Problem = { code?: string; detail?: string };

export default function Entrar() {
  const router = useRouter();
  const { mode = 'signup', returnTo } = useLocalSearchParams<{ mode?: 'signup' | 'login'; returnTo?: string }>();
  const signup = mode !== 'login';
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
  const [turnstileToken, setTurnstileToken] = useState<string>();
  const [support, setSupport] = useState(false);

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
    const poll = async () => {
      const r = await getOtpDelivery(challenge);
      if (r.status === 200 && r.data.show_support_contact) setSupport(true);
    };
    const id = setInterval(() => void poll(), SUPPORT_POLL_MS);
    return () => clearInterval(id);
  }, [challenge]);

  async function send(token = turnstileToken) {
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
        setTurnstileToken(undefined);
        return;
      }
      const p = r.data as Problem;
      if (p.code === 'identity.turnstile_required') setNeedsTurnstile(true);
      setError(p.detail ?? t('auth.otp.error'));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!challenge || code.length !== 6) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await verifyOtp({ challenge_id: challenge, code, surface: 'consumer_app' });
      if (r.status === 200) {
        await saveSession(r.data);
        router.replace((returnTo && returnTo.startsWith('/') ? returnTo : '/appointments') as Href);
        return;
      }
      setError((r.data as Problem).detail ?? t('auth.otp.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C02">
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.top}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('auth.otp.back')} onPress={() => router.back()} style={s.back}>
            <SvgXml xml={arrowLeft} width={20} height={20} />
          </Pressable>
          <View style={s.flex} />
          {signup ? <Text style={s.caption}>{t('auth.otp.step')}</Text> : null}
        </View>
        {signup ? (
          <View style={s.progress} accessible={false}>
            <View style={[s.bar, s.barOn]} />
            <View style={s.bar} />
          </View>
        ) : null}
        <Text accessibilityRole="header" style={s.title}>
          {t(signup ? 'auth.otp.title' : 'auth.otp.title_login')}
        </Text>
        <Text style={s.subtitle}>{t(signup ? 'auth.otp.subtitle' : 'auth.otp.subtitle_login')}</Text>
        {signup ? <TextField label={t('auth.otp.name')} value={name} onChangeText={setName} autoComplete="name" textContentType="name" error={fieldError.name} testID="name" /> : null}
        <TextField
          label={t('auth.otp.phone')}
          value={phone}
          onChangeText={(v) => setPhone(maskPhone(v))}
          placeholder={t('auth.otp.phone_placeholder')}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
          editable={!challenge}
          error={fieldError.phone}
          testID="phone"
        />
        {challenge ? (
          <View style={s.card}>
            <Text style={s.small}>{t('auth.otp.sent_to', { phone: hidePhone(phone) })}</Text>
            <OtpInput value={code} onChange={setCode} />
            <View style={s.row}>
              {left > 0 ? (
                <Text style={s.caption} accessibilityLiveRegion="polite" testID="resend-countdown">
                  {t('auth.otp.resend_in', { time: formatCountdown(left) })}
                </Text>
              ) : (
                <LinkButton label={t('auth.otp.resend')} onPress={() => void send()} disabled={busy} testID="resend" />
              )}
              <View style={s.flex} />
              <LinkButton
                label={t('auth.otp.change_phone')}
                onPress={() => {
                  setChallenge(undefined);
                  setSupport(false);
                }}
                testID="change-phone"
              />
            </View>
            {support ? (
              <Text style={s.small} testID="support-contact" accessibilityLiveRegion="polite">
                {t('auth.otp.support')}
              </Text>
            ) : null}
          </View>
        ) : null}
        {needsTurnstile ? <Turnstile onToken={(tk) => { setTurnstileToken(tk); void send(tk); }} /> : null}
        {error ? (
          <Text style={s.error} accessibilityRole="alert" testID="form-error">
            {error}
          </Text>
        ) : null}
        <View style={s.flex} />
        {challenge ? (
          <Button label={t('auth.otp.verify')} onPress={() => void verify()} disabled={busy || code.length !== 6} testID="verify" />
        ) : (
          <Button label={busy ? t('auth.otp.loading') : t('auth.otp.send')} onPress={() => void send()} disabled={busy} testID="send" />
        )}
        <Text style={[s.caption, s.center]}>{t('auth.otp.terms')}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const caption = { fontFamily: fontFamilyFor(500), fontSize: 12, lineHeight: 17, letterSpacing: 0.2 };
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 20 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  caption: { ...caption, color: c.text.secondary },
  progress: { flexDirection: 'row', gap: 6 },
  bar: { flex: 1, height: 6, borderRadius: 4, backgroundColor: c.border.default },
  barOn: { backgroundColor: c.surface.brand },
  title: { fontFamily: fontFamilyFor(700), fontSize: 32, lineHeight: 37, letterSpacing: -1, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderRadius: 20, padding: 16, gap: 12, shadowColor: c.text.primary, shadowOpacity: 0.07, shadowRadius: 20, shadowOffset: { width: 0, height: 6 }, elevation: 2 },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  row: { flexDirection: 'row', alignItems: 'center' },
  error: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.feedback.error.DEFAULT },
  center: { textAlign: 'center' },
});

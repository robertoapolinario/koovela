import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button, TextField } from '@koovela/ui-native';
import { getConsumerProfile, updateConsumerProfile } from '@koovela/sdk/identity';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import { arrowLeft, lock } from '../../assets/auth/svg';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * C09 · Cadastro etapa 2 (Figma 6:456; spec 003 US2): e-mail, CPF e data de nascimento quando a ação
 * pede (`identity.stage2_required` traz `return_to`). CPF e nascimento gravados ficam travados; o
 * e-mail vale depois do link de confirmação. As preferências de notificação da tela são da spec 011.
 */
const c = tokens.color;
type Problem = { code?: string; detail?: string };

const maskCpfInput = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return [d.slice(0, 3), d.slice(3, 6), d.slice(6, 9)].filter(Boolean).join('.') + (d.length > 9 ? `-${d.slice(9)}` : '');
};
const maskDateInput = (v: string) => {
  const d = v.replace(/\D/g, '').slice(0, 8);
  return [d.slice(0, 2), d.slice(2, 4), d.slice(4)].filter(Boolean).join('/');
};
/** "14/03/1992" → "1992-03-14". */
const toIsoDate = (v: string) => (/^\d{2}\/\d{2}\/\d{4}$/.test(v) ? `${v.slice(6)}-${v.slice(3, 5)}-${v.slice(0, 2)}` : undefined);
const fromIsoDate = (v: string) => `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}`;

export default function Etapa2() {
  const router = useRouter();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const [email, setEmail] = useState('');
  const [cpf, setCpf] = useState('');
  const [cpfLocked, setCpfLocked] = useState<string | null>(null);
  const [birth, setBirth] = useState('');
  const [birthLocked, setBirthLocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldError, setFieldError] = useState<{ cpf?: string; birth?: string }>({});
  const [pending, setPending] = useState<string>();

  useEffect(() => {
    void getConsumerProfile().then((r) => {
      if (r.status !== 200) return;
      if (r.data.email) setEmail(r.data.email);
      if (r.data.cpf_masked) setCpfLocked(r.data.cpf_masked);
      if (r.data.birth_date) {
        setBirth(fromIsoDate(r.data.birth_date));
        setBirthLocked(true);
      }
    });
  }, []);

  async function save() {
    const digits = cpf.replace(/\D/g, '');
    const iso = toIsoDate(birth);
    const errs = { ...(!cpfLocked && digits.length !== 11 ? { cpf: t('auth.stage2.cpf_invalid') } : {}), ...(!birthLocked && !iso ? { birth: t('auth.stage2.birth_invalid') } : {}) };
    setFieldError(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await updateConsumerProfile({ email: email.trim(), ...(cpfLocked ? {} : { cpf: digits }), ...(birthLocked || !iso ? {} : { birth_date: iso }) });
      if (r.status !== 200) return setError((r.data as Problem).detail ?? t('auth.otp.error'));
      if (r.data.profile_stage === 2) return router.replace((returnTo?.startsWith('/') ? returnTo : '/profile') as Href);
      if (r.data.cpf_masked) setCpfLocked(r.data.cpf_masked);
      if (r.data.birth_date) setBirthLocked(true);
      if (!r.data.email_verified && r.data.email) setPending(r.data.email);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C09">
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <View style={s.top}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('auth.stage2.back')} onPress={() => router.back()} style={s.back}>
            <SvgXml xml={arrowLeft} width={20} height={20} />
          </Pressable>
          <View style={s.flex} />
          <Text style={s.caption}>{t('auth.stage2.code')}</Text>
        </View>
        <View style={s.progress} accessible={false}>
          <View style={[s.bar, s.barOn]} />
          <View style={[s.bar, s.barOn]} />
        </View>
        <Text accessibilityRole="header" style={s.title}>
          {t('auth.stage2.title')}
        </Text>
        <View style={s.info}>
          <SvgXml xml={lock} width={18} height={18} />
          <Text style={s.infoText}>{t('auth.stage2.subtitle')}</Text>
        </View>
        <TextField label={t('auth.stage2.email')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" testID="email" />
        <TextField
          label={t('auth.stage2.cpf')}
          value={cpfLocked ?? cpf}
          editable={!cpfLocked}
          onChangeText={(v) => setCpf(maskCpfInput(v))}
          keyboardType="number-pad"
          error={fieldError.cpf}
          testID="cpf"
        />
        <TextField
          label={t('auth.stage2.birth_date')}
          value={birth}
          editable={!birthLocked}
          onChangeText={(v) => setBirth(maskDateInput(v))}
          placeholder={t('auth.stage2.birth_date_placeholder')}
          keyboardType="number-pad"
          error={fieldError.birth}
          testID="birth"
        />
        {pending ? (
          <Text style={s.notice} accessibilityLiveRegion="polite" testID="email-pending">
            {t('auth.stage2.email_pending', { email: pending })}
          </Text>
        ) : null}
        {error ? (
          <Text style={s.error} accessibilityRole="alert" testID="form-error">
            {error}
          </Text>
        ) : null}
      </ScrollView>
      <View style={s.footer}>
        <Button label={t('auth.stage2.save')} onPress={() => void save()} disabled={busy} testID="save" />
      </View>
    </SafeAreaView>
  );
}

const caption = { fontFamily: fontFamilyFor(500), fontSize: 12, lineHeight: 17, letterSpacing: 0.2 };
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 16 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  caption: { ...caption, color: c.text.secondary },
  progress: { flexDirection: 'row', gap: 6 },
  bar: { flex: 1, height: 6, borderRadius: 4, backgroundColor: c.border.default },
  barOn: { backgroundColor: c.surface.brand },
  title: { fontFamily: fontFamilyFor(700), fontSize: 32, lineHeight: 37, letterSpacing: -1, color: c.text.primary },
  info: { flexDirection: 'row', gap: 10, padding: 14, borderRadius: 16, backgroundColor: c.feedback.info.bg },
  infoText: { fontFamily: fontFamilyFor(400), flex: 1, fontSize: 13, lineHeight: 19, color: c.feedback.info.DEFAULT },
  notice: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.feedback.error.DEFAULT },
  footer: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 14, borderTopWidth: 1, borderTopColor: c.border.default, backgroundColor: c.surface.card },
});

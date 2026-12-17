import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button, OtpInput } from '@koovela/ui-native';
import { requestAccountDeletion, requestDeletionOtp } from '@koovela/sdk/identity';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { clearSession } from '../session';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * Excluir minha conta (spec 003, T082; C18 › Privacidade; REQ-IDN-070, SC-008): o código vai por SMS
 * ao abrir a tela; com o código, "Excluir conta" (terceiro toque). Com agendamentos futuros, pede a
 * confirmação explícita.
 */
const c = tokens.color;
type Problem = { code?: string; detail?: string };

export default function Excluir() {
  const router = useRouter();
  const [challenge, setChallenge] = useState<string>();
  const [code, setCode] = useState('');
  const [future, setFuture] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void requestDeletionOtp().then((r) => (r.status === 202 ? setChallenge(r.data.challenge_id) : setError((r.data as Problem).detail ?? t('auth.otp.error'))));
  }, []);
  async function confirm(ack: boolean) {
    if (!challenge) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await requestAccountDeletion({ challenge_id: challenge, code, ...(ack ? { acknowledge_future_appointments: true } : {}) });
      if (r.status === 202) {
        await clearSession();
        return router.replace('/');
      }
      const p = r.data as Problem;
      if (p.code === 'identity.future_appointments') return setFuture(true);
      setError(p.detail ?? t('auth.otp.error'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SafeAreaView style={s.page} testID="screen-C18-delete">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('profile.delete_title')}
        </Text>
        <Text style={s.small}>{t('profile.delete_text')}</Text>
        <OtpInput value={code} onChange={setCode} />
        {future ? <Text style={s.small}>{t('profile.delete_future')}</Text> : null}
        {error ? (
          <Text style={s.error} accessibilityRole="alert" testID="form-error">
            {error}
          </Text>
        ) : null}
        <Button label={future ? t('profile.delete_future_confirm') : t('profile.delete_confirm')} onPress={() => void confirm(future)} disabled={busy || !challenge || code.length !== 6} testID="delete-confirm" />
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 16 },
  title: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 29, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.feedback.error.DEFAULT },
});

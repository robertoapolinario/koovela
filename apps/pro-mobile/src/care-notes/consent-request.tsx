import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { confirmCounterOtp, requestCareConsent } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

const c = tokens.color;
const RESEND_SECONDS = 60;
const CODE_LENGTH = 6;

export interface ConsentRequestProps {
  readonly consumerId: string;
  readonly consumerName: string;
  readonly businessId?: string | undefined;
  readonly onGranted: () => void;
}

/** K02 sem permissão: pede pelo celular do cliente ou por código (Figma 212:1331; spec 020, REQ-ANO-002/003). */
export function ConsentRequest({ consumerId, consumerName, businessId, onGranted }: ConsentRequestProps) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [cooldown]);

  async function ask(channel: 'notice_link' | 'counter_otp') {
    setBusy(true);
    setError(null);
    const r = await requestCareConsent({ consumer_id: consumerId, ...(businessId ? { business_id: businessId } : {}), channel }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 202) return setError(t('care_notes.ask_error'));
    if (channel === 'notice_link') return setSent(true);
    setRequestId(r.data.request_id);
    setPhone(r.data.phone_masked ?? '•••');
    setCode('');
    setCooldown(RESEND_SECONDS);
  }

  async function confirm() {
    if (!requestId) return;
    setBusy(true);
    setError(null);
    const r = await confirmCounterOtp(requestId, { code }).catch(() => undefined);
    setBusy(false);
    if (r?.status === 200) onGranted();
    else setError(t('care.counter.otp_invalid'));
  }

  return (
    <View style={s.group} testID="k02-consent-request">
      <View style={s.warning}>
        <Text style={s.strong}>{t('care_notes.no_consent_title', { name: consumerName })}</Text>
        <Text style={s.text}>{t('care_notes.no_consent_body')}</Text>
      </View>
      <View style={s.card}>
        {requestId ? (
          <>
            <Text style={s.text}>{t('care.counter.subtitle', { phone, consumer: consumerName })}</Text>
            <TextInput
              accessibilityLabel={t('care.counter.otp_label')}
              keyboardType="number-pad"
              maxLength={CODE_LENGTH}
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, ''))}
              style={s.input}
              testID="k02-consent-otp"
            />
            <Pressable accessibilityRole="button" disabled={busy || code.length !== CODE_LENGTH} onPress={() => void confirm()} style={s.primaryBtn} testID="k02-consent-confirm">
              <Text style={s.primaryText}>{t('care.counter.confirm')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy || cooldown > 0} onPress={() => void ask('counter_otp')} style={s.secondaryBtn}>
              <Text style={s.text}>{cooldown > 0 ? t('care.counter.resend_wait', { time: `0:${String(cooldown).padStart(2, '0')}` }) : t('care.counter.resend_now')}</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text accessibilityRole="header" style={s.strong}>
              {t('care_notes.ask_title')}
            </Text>
            <Text style={s.text}>{t('care_notes.ask_body', { name: consumerName })}</Text>
            <Pressable accessibilityRole="button" disabled={busy || sent} onPress={() => void ask('notice_link')} style={s.primaryBtn} testID="k02-consent-send">
              <Text style={s.primaryText}>{t('care_notes.ask_send', { name: consumerName })}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => void ask('counter_otp')} style={s.secondaryBtn} testID="k02-consent-code">
              <Text style={s.text}>{t('care_notes.ask_code', { name: consumerName })}</Text>
            </Pressable>
          </>
        )}
      </View>
      {sent ? (
        <Text accessibilityRole="status" style={s.strong} testID="k02-consent-sent">
          {t('care_notes.ask_sent', { name: consumerName })}
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={s.errorText} testID="k02-consent-error">
          {error}
        </Text>
      ) : null}
      <Text style={s.muted}>{t('care_notes.ask_own')}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 12 },
  warning: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.feedback.warning.DEFAULT, backgroundColor: c.feedback.warning.bg, gap: 4 },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 12 },
  strong: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  text: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  input: { minHeight: 44, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, color: c.text.primary, fontSize: 18, letterSpacing: 4 },
  primaryBtn: { minHeight: 44, padding: 12, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: c.text['on-brand'], fontFamily: fontFamilyFor(600) },
  secondaryBtn: { minHeight: 44, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
});

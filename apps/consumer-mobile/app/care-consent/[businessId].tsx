import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { decideCareConsent, listMyCareConsents, type CareConsentItem } from '@koovela/sdk/care-notes';
import { EmptyScreen } from '@koovela/ui-native';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon, type IconName } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;

const SUMMARY_ROWS: readonly { readonly icon: IconName; readonly titleKey: string; readonly bodyKey: string }[] = [
  { icon: 'file', titleKey: 'care.consent.what_title', bodyKey: 'care.consent.what_body' },
  { icon: 'eye', titleKey: 'care.consent.who_title', bodyKey: 'care.consent.who_body' },
  { icon: 'clock', titleKey: 'care.consent.how_long_title', bodyKey: 'care.consent.how_long_body' },
  { icon: 'lock', titleKey: 'care.consent.control_title', bodyKey: 'care.consent.control_body' },
];

/** C32 · Pedido de consentimento para anotações (spec 020 US1, Figma 209:2239). */
export default function CareConsentMobile() {
  const careOn = useFlag('engagement.care_notes');
  if (!careOn) return <Redirect href="/profile" />;
  return <ConsentScreen />;
}

function ConsentScreen() {
  const router = useRouter();
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  const [item, setItem] = useState<CareConsentItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [showFull, setShowFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<'granted' | 'refused' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listMyCareConsents();
      if (r.status === 200) {
        const found = r.data.items.find((x) => x.business_id === businessId) ?? null;
        setItem(found);
      } else {
        setItem(null);
      }
    } catch {
      setItem(null);
    } finally {
      setLoading(false);
    }
  }, [businessId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(decision: 'grant' | 'refuse') {
    if (!item || !businessId) return;
    setBusy(true);
    setError(null);
    try {
      const r = await decideCareConsent(businessId, { decision, text_version: item.text_version, channel: 'app' });
      if (r.status === 200) setOutcome(decision === 'grant' ? 'granted' : 'refused');
      else setError(t('care.consent.error'));
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusy(false);
    }
  }

  if (!loading && !item && !outcome) {
    return <EmptyScreen code="C32" title={t('care.consent.nav_title')} />;
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C32">
      <ScrollView contentContainerStyle={s.content}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('nav.back')} onPress={() => router.back()} style={s.backBtn}>
            <Icon name="arrow-left" color={c.text.primary} size={20} />
          </Pressable>
          <Text style={s.navTitle}>{t('care.consent.nav_title')}</Text>
          <View style={s.spacer} />
        </View>

        {loading ? (
          <Text style={s.body}>{t('care.consent.loading')}</Text>
        ) : outcome ? (
          <View style={s.card} testID={`consent-outcome-${outcome}`}>
            <Text accessibilityRole="header" style={s.title}>
              {t(outcome === 'granted' ? 'care.consent.granted_title' : 'care.consent.refused_title')}
            </Text>
            <Text style={s.body}>
              {t(outcome === 'granted' ? 'care.consent.granted_body' : 'care.consent.refused_body', {
                business: item?.business_name ?? '',
              })}
            </Text>
          </View>
        ) : item ? (
          <>
            <Text accessibilityRole="header" style={s.title}>
              {t('care.consent.question_title', { business: item.business_name })}
            </Text>

            <View style={s.card}>
              {SUMMARY_ROWS.map((row) => (
                <View key={row.titleKey} style={s.summaryRow}>
                  <Icon name={row.icon} color={c.text.primary} size={20} />
                  <View style={s.summaryText}>
                    <Text style={s.rowTitle}>{t(row.titleKey)}</Text>
                    <Text style={s.rowBody}>{t(row.bodyKey)}</Text>
                  </View>
                </View>
              ))}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(showFull ? 'care.consent.hide_full_text' : 'care.consent.read_full_text')}
              onPress={() => setShowFull((v) => !v)}
              style={s.ghostBtn}
              testID="toggle-full-text"
            >
              <Text style={s.ghostText}>{t(showFull ? 'care.consent.hide_full_text' : 'care.consent.read_full_text')}</Text>
            </Pressable>

            {showFull ? (
              <View style={s.card} testID="full-consent-text">
                <Text style={s.rowBody}>{item.consent_text}</Text>
              </View>
            ) : null}

            {error ? (
              <Text accessibilityRole="alert" style={s.error}>
                {error}
              </Text>
            ) : null}

            <View style={s.actions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('care.consent.refuse')}
                disabled={busy}
                onPress={() => void decide('refuse')}
                style={[s.secondaryBtn, busy && s.disabled]}
                testID="btn-refuse"
              >
                <Text style={s.secondaryText}>{t('care.consent.refuse')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('care.consent.grant')}
                disabled={busy}
                onPress={() => void decide('grant')}
                style={[s.secondaryBtn, busy && s.disabled]}
                testID="btn-grant"
              >
                <Text style={s.secondaryText}>{t('care.consent.grant')}</Text>
              </Pressable>
            </View>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spacer: { width: 40 },
  navTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  title: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 29, color: c.text.primary, letterSpacing: -0.5 },
  body: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 20, padding: 16, gap: 14 },
  summaryRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  summaryText: { flex: 1, gap: 2 },
  rowTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  rowBody: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  ghostBtn: { height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 999 },
  ghostText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.brand },
  actions: { flexDirection: 'row', gap: 12 },
  secondaryBtn: {
    flex: 1,
    height: 52,
    borderRadius: 999,
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.strong,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  secondaryText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.heading },
  disabled: { opacity: 0.6 },
  error: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.feedback.error.fg },
});

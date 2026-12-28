/* eslint-disable i18next/no-literal-string */
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { apiBaseFromHost } from '@koovela/sdk';
import { getMyProProfile, updateMyProProfile, type SelfProProfile } from '@koovela/sdk/workforce';
import { router, type Href } from 'expo-router';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

interface PortfolioSummary {
  photo_id: string;
  caption: string | null;
  state: 'pending' | 'approved' | 'rejected';
}

const PORTFOLIO_STATE: Record<PortfolioSummary['state'], string> = {
  pending: 'Pendente',
  approved: 'Aprovada',
  rejected: 'Recusada',
};

const c = tokens.color;

/** K05 · Meu perfil profissional (spec 007 US7, D44, app do colaborador, Figma 16:378). */
export default function ProfileScreen() {
  const reviewsOn = useFlag('engagement.reviews');
  const [profile, setProfile] = useState<SelfProProfile>();
  const [bio, setBio] = useState('');
  const [specialties, setSpecialties] = useState('');
  const [consent, setConsent] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string>();
  const [portfolioCount, setPortfolioCount] = useState(0);
  const [portfolioItems, setPortfolioItems] = useState<PortfolioSummary[]>([]);

  const load = useCallback(async () => {
    const r = await getMyProProfile().catch(() => undefined);
    if (r?.status === 200) {
      setProfile(r.data);
      setBio(r.data.bio ?? '');
      setSpecialties(r.data.specialties.join(', '));
      setConsent(Boolean(r.data.image_consent_at));
    }
    const pr = await fetch(`${apiBaseFromHost('app.koovela.com', 'https:')}/v1/pro/portfolio`, { credentials: 'include' })
      .then((res) => (res.ok ? (res.json() as Promise<{ items: PortfolioSummary[]; count: number }>) : undefined))
      .catch(() => undefined);
    if (pr) {
      setPortfolioCount(pr.count);
      setPortfolioItems(pr.items);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    const list = specialties.split(',').map((item) => item.trim()).filter(Boolean);
    const r = await updateMyProProfile({ bio: bio.trim() || null, specialties: list }).catch(() => undefined);
    if (r?.status === 200) {
      setSavedMsg(t('workforce.profile_saved'));
      await load();
    }
  }

  return (
    <SafeAreaView testID="screen-K05" style={s.page}>
      <ScrollView contentContainerStyle={s.content}>
        <Text style={s.title}>{t('workforce.pro_profile_title')}</Text>
        {profile ? <Text style={s.muted}>{profile.display_name}</Text> : null}
        {savedMsg ? <Text style={s.muted}>{savedMsg}</Text> : null}
        <View style={s.card}>
          <Text style={s.label}>{t('workforce.pro_bio')}</Text>
          <TextInput accessibilityLabel={t('workforce.pro_bio')} value={bio} onChangeText={setBio} multiline style={s.input} />
          <Text style={s.label}>{t('workforce.specialties')}</Text>
          <TextInput accessibilityLabel={t('workforce.specialties')} value={specialties} onChangeText={setSpecialties} style={s.input} />
          <View style={s.row}>
            <Switch accessibilityLabel={t('workforce.pro_photo_consent')} value={consent} onValueChange={setConsent} />
            <Text style={s.consent}>{t('workforce.pro_photo_consent')}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={() => void save()} style={s.btn}>
            <Text style={s.btnText}>{t('workforce.save_profile')}</Text>
          </Pressable>
        </View>
        <View style={s.card}>
          <Text style={s.label}>{`Portfólio (${portfolioCount}/30)`}</Text>
          {portfolioItems.length === 0 ? (
            <Text style={s.muted}>Nenhuma foto enviada ainda. Fotos passam por aprovação antes de ficar públicas.</Text>
          ) : (
            portfolioItems.slice(0, 5).map((item) => (
              <Text key={item.photo_id} style={s.muted}>
                {`${item.caption ?? 'Foto'} · ${PORTFOLIO_STATE[item.state]}`}
              </Text>
            ))
          )}
        </View>
        <View style={s.card}>
          {reviewsOn ? (
            <Pressable accessibilityRole="button" onPress={() => router.push('/profile/reviews' as Href)} style={s.linkBtn} testID="row-pro-reviews">
              <Text style={s.linkText}>{t('review.own_title')}</Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/profile/payee' as Href)}
            style={s.linkBtn}
            testID="row-pro-payee"
          >
            <Text style={s.linkText}>{t('payments.payee.profile_link')}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 14, padding: 14, gap: 10 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 10, padding: 10, color: c.text.primary },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  consent: { fontFamily: fontFamilyFor(400), flex: 1, fontSize: 13, color: c.text.secondary },
  btn: { backgroundColor: c.surface.brand, borderRadius: 10, padding: 12, alignItems: 'center' },
  btnText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  linkText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.brand },
});

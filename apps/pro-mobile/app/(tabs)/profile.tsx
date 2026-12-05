import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getMyProProfile, updateMyProProfile, type SelfProProfile } from '@koovela/sdk/workforce';

const c = tokens.color;

/** K05 · Meu perfil profissional (spec 007 US7, D44, app do colaborador). */
export default function ProfileScreen() {
  const [profile, setProfile] = useState<SelfProProfile>();
  const [bio, setBio] = useState('');
  const [specialties, setSpecialties] = useState('');
  const [consent, setConsent] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string>();

  const load = useCallback(async () => {
    const r = await getMyProProfile().catch(() => undefined);
    if (r?.status === 200) {
      setProfile(r.data);
      setBio(r.data.bio ?? '');
      setSpecialties(r.data.specialties.join(', '));
      setConsent(Boolean(r.data.image_consent_at));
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
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: c.text.primary },
  label: { fontSize: 14, fontWeight: '600', color: c.text.primary },
  muted: { fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 14, padding: 14, gap: 10 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 10, padding: 10, color: c.text.primary },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  consent: { flex: 1, fontSize: 13, color: c.text.secondary },
  btn: { backgroundColor: c.brand.terracota.DEFAULT, borderRadius: 10, padding: 12, alignItems: 'center' },
  btnText: { fontSize: 15, fontWeight: '600', color: c.text.primary },
});

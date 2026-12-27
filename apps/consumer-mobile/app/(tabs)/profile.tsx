import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { Button } from '@koovela/ui-native';
import { getConsumerProfile, type ConsumerProfile } from '@koovela/sdk/identity';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import { chevronRight, user, xIcon } from '../../assets/auth/svg';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/**
 * C18 · Perfil e notificações (Figma 8:640; spec 003 US8, T082): nome e celular, dados pessoais (etapa
 * 2), aparelhos conectados e "Excluir minha conta" em até 3 toques (SC-008). Notificações (011), meios
 * de pagamento (012) e "Baixar meus dados" (022) entram com as specs donas.
 */
const c = tokens.color;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

function Row({ icon, label, onPress, danger = false, testID }: { readonly icon: string; readonly label: string; readonly onPress: () => void; readonly danger?: boolean; readonly testID?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={s.row} testID={testID}>
      <SvgXml xml={icon} width={20} height={20} />
      <Text style={[s.rowText, danger ? s.danger : null]}>{label}</Text>
      <SvgXml xml={chevronRight} width={18} height={18} />
    </Pressable>
  );
}

export default function Profile() {
  const router = useRouter();
  const careOn = useFlag('engagement.care_notes');
  const [me, setMe] = useState<ConsumerProfile | null>();
  useFocusEffect(
    useCallback(() => {
      void getConsumerProfile()
        .then((r) => setMe(r.status === 200 ? r.data : null))
        .catch(() => setMe(null));
    }, []),
  );
  return (
    <SafeAreaView style={s.page} testID="screen-C18">
      <ScrollView contentContainerStyle={s.content}>
        {me ? (
          <View style={s.header}>
            <View style={s.avatar}>
              <Text style={s.avatarText}>{initials(me.name)}</Text>
            </View>
            <View style={s.flex}>
              <Text accessibilityRole="header" style={s.name}>
                {me.name}
              </Text>
              <Text style={s.caption}>{t('profile.verified', { phone: me.phone_masked })}</Text>
            </View>
          </View>
        ) : me === null ? (
          <View style={s.flexGap}>
            <Text style={s.caption}>{t('profile.logged_out')}</Text>
            <Button label={t('profile.login')} onPress={() => router.push({ pathname: '/entrar', params: { mode: 'login', returnTo: '/profile' } })} />
          </View>
        ) : null}
        <Text style={s.section}>{t('profile.account')}</Text>
        <View style={s.card}>
          <Row icon={user} label={t('profile.personal')} onPress={() => router.push({ pathname: '/perfil/etapa-2', params: { returnTo: '/profile' } })} testID="row-personal" />
          <Row icon={user} label={t('payments.profile_link')} onPress={() => router.push('/perfil/pagamentos' as Href)} testID="row-payment-methods" />
          {careOn ? <Row icon={user} label={t('care.consent.profile_link')} onPress={() => router.push('/perfil/anotacoes' as Href)} testID="row-care-consents" /> : null}
          <Row icon={user} label={t('profile.devices')} onPress={() => router.push('/perfil/aparelhos' as Href)} testID="row-devices" />
        </View>
        <Text style={s.section}>{t('profile.privacy')}</Text>
        <View style={s.card}>
          <Row icon={xIcon} label={t('profile.delete')} onPress={() => router.push('/perfil/excluir' as Href)} danger testID="row-delete" />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const caption = { fontFamily: fontFamilyFor(500), fontSize: 12, lineHeight: 17, letterSpacing: 0.2 };
const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: c.surface['brand-subtle'], alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: fontFamilyFor(600), fontSize: 18, color: c.text.brand },
  flex: { flex: 1 },
  flexGap: { gap: 12 },
  name: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 29, letterSpacing: -0.5, color: c.text.primary },
  caption: { ...caption, color: c.text.secondary },
  section: { ...caption, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 48 },
  rowText: { fontFamily: fontFamilyFor(400), flex: 1, fontSize: 15, lineHeight: 22, color: c.text.primary },
  danger: { color: c.feedback.error.DEFAULT },
});

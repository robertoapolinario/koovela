import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-native';
import { Logo } from '@koovela/ui-native/logo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import { elo } from '../../assets/auth/svg';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

/** C01 · Abertura e instalação (Figma 5:2): entrada para o cadastro (Começar) ou login (Já tenho conta). */
const c = tokens.color;
/** Altura do logo no frame C01 (Figma 5:2). */
const LOGO_HEIGHT = 28;

export default function Welcome() {
  const router = useRouter();
  const { returnTo } = useLocalSearchParams<{ returnTo?: string }>();
  const go = (mode: 'signup' | 'login') => router.push({ pathname: '/entrar', params: { mode, ...(returnTo ? { returnTo } : {}) } });
  return (
    <SafeAreaView style={s.page} testID="screen-C01">
      <View style={s.art} accessible={false}>
        <SvgXml xml={elo} width={390} height={330} />
      </View>
      <View style={s.content}>
        <Logo variant="negative" height={LOGO_HEIGHT} />
        <Text accessibilityRole="header" style={s.title}>
          {t('auth.welcome.title')}
        </Text>
        <Text style={s.subtitle}>{t('auth.welcome.subtitle')}</Text>
        <View style={s.flex} />
        <Button label={t('auth.welcome.start')} onPress={() => go('signup')} testID="welcome-start" />
        <Pressable accessibilityRole="button" accessibilityLabel={t('auth.welcome.have_account')} onPress={() => go('login')} style={s.secondary} testID="welcome-login">
          <Text style={s.secondaryText}>{t('auth.welcome.have_account')}</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.nav },
  art: { alignItems: 'center', marginTop: 43 },
  content: { flex: 1, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 24, gap: 14 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 32, lineHeight: 37, letterSpacing: -1, color: c.text['on-brand'] },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text['on-dark-muted'] },
  flex: { flex: 1 },
  secondary: { minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text['on-brand'] },
});

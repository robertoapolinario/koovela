import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SvgXml } from 'react-native-svg';
import logo from '../../assets/auth/logo-negativo.png';
import { elo } from '../../assets/auth/svg';

/** C01 · Abertura e instalação (Figma 5:2): entrada para o cadastro (Começar) ou login (Já tenho conta). */
const c = tokens.color;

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
        <Image source={logo} accessibilityLabel={t('shell.brand')} style={s.logo} resizeMode="contain" />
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
  logo: { width: 129, height: 28 },
  title: { fontSize: 32, fontWeight: '700', lineHeight: 37, letterSpacing: -1, color: c.brand.creme.DEFAULT },
  subtitle: { fontSize: 15, lineHeight: 22, color: c.brand.oliveira['100'] },
  flex: { flex: 1 },
  secondary: { minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 15, fontWeight: '600', color: c.brand.creme.DEFAULT },
});

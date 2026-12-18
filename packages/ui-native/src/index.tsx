import navigation from '@koovela/contracts/ui/shell-navigation.json';
import { tokens } from '@koovela/design-tokens';
import type { IconName } from '@koovela/design-tokens/icons';
import { t } from '@koovela/i18n';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { nativeFlags, type FlagsFetcher, type FlagStorage } from '@koovela/platform-flags/client';
import { FlagsProvider, useFlag } from '@koovela/platform-flags/react';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import { configureSdk, useGetHealth } from '@koovela/sdk';
import { fontFamilyFor } from './fonts.ts';
import { AppState, Pressable, StyleSheet, Text, View, type PressableProps } from 'react-native';

/** Componentes nativos equivalentes aos da web, só com tokens (REQ-FND-060/061). */
const px = (v: string) => Number.parseFloat(v);
export const TOUCH_TARGET = px(tokens.size['touch-target']);
const c = tokens.color;

interface Typo {
  readonly fontSize: string;
  readonly fontWeight: number;
  readonly lineHeight: number;
}
/** Estilo de texto a partir do token de tipografia: a família da DM Sans do peso (carregada por useKoovelaFonts). */
const type = (tk: Typo) => ({ fontFamily: fontFamilyFor(tk.fontWeight), fontSize: px(tk.fontSize), lineHeight: Math.round(px(tk.fontSize) * tk.lineHeight) });
const f = tokens.font as unknown as { title: Record<'2', Typo>; number: Typo; button: Typo; small: Typo };

export interface NativeTab {
  readonly key: string;
  readonly label: string;
  readonly screen: string;
  readonly flag?: string;
  /** Ícone da aba (Figma 4:114 e 4:199), desenhado por `Icon` de `@koovela/ui-native/icon`. */
  readonly icon?: IconName;
}

/** Abas do app a partir do contrato de UI (REQ-FND-063). */
export function nativeTabs(shell: 'consumer-mobile' | 'pro-mobile'): NativeTab[] {
  const raw = (navigation.shells as unknown as Record<string, { items: { key: string; label_i18n: string; screen: string; flag?: string; icon?: IconName }[] }>)[shell];
  if (!raw) throw new Error(`shell desconhecido: ${shell}`);
  return raw.items.map((i) => ({
    key: i.key.replace(/_/g, '-'),
    label: t(i.label_i18n),
    screen: i.screen,
    ...(i.flag ? { flag: i.flag } : {}),
    ...(i.icon ? { icon: i.icon } : {}),
  }));
}

const caption = tokens.font.caption as unknown as Typo;
/** Barra de abas (Figma 4:114 e 4:199): ativo em text.brand, inativo em text.secondary, rótulo em legenda. */
export const tabBarTheme = {
  tabBarActiveTintColor: c.text.brand,
  tabBarInactiveTintColor: c.text.secondary,
  tabBarLabelStyle: type(caption),
  tabBarStyle: { backgroundColor: c.surface.card, borderTopColor: c.border.default },
  tabBarItemStyle: { minHeight: TOUCH_TARGET },
  headerStyle: { backgroundColor: c.surface.card },
  headerTintColor: c.text.primary,
} as const;

export function Button({ label, ...rest }: PressableProps & { readonly label: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} style={styles.button} {...rest}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, selected = false, ...rest }: PressableProps & { readonly label: string; readonly selected?: boolean }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }} style={[styles.chip, selected && styles.chipSelected]} {...rest}>
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

/** Tela vazia com o código da tela do protótipo (REQ-FND-063). */
export function EmptyScreen({ code, title, children }: { readonly code: string; readonly title: string; readonly children?: ReactNode }) {
  return (
    <View style={styles.screen} testID={`screen-${code}`}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      <Text style={styles.code}>{t('shell.empty_screen', { code })}</Text>
      {children}
      <ApiStatus />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: px(tokens.space['5']), gap: px(tokens.space['3']), backgroundColor: c.surface.page },
  title: { ...type(f.title['2']), color: c.text.primary },
  code: { ...type(f.number), color: c.text.brand },
  button: { minHeight: TOUCH_TARGET, paddingHorizontal: px(tokens.space['4']), borderRadius: px(tokens.radius.md), backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  buttonText: { ...type(f.button), color: c.text['on-brand'] },
  chip: { minHeight: TOUCH_TARGET, paddingHorizontal: px(tokens.space['3']), borderRadius: px(tokens.radius.pill), backgroundColor: c.surface.muted, borderWidth: 1, borderColor: c.border.default, justifyContent: 'center' },
  chipSelected: { backgroundColor: c.surface['brand-subtle'], borderColor: c.surface.brand },
  chipText: { ...type(f.small), color: c.text.primary },
  status: { ...type(f.small), color: c.text.secondary, padding: px(tokens.space['3']), textAlign: 'center', backgroundColor: c.surface.card },
  banner: { padding: px(tokens.space['2']), backgroundColor: c.surface['brand-subtle'], borderBottomWidth: 1, borderBottomColor: c.border.default },
  bannerText: { ...type(f.small), color: c.text.primary, textAlign: 'center' },
});

/** Tela de uma aba: título vem do contrato + i18n (nada de texto literal no app). */
export function TabScreen({ shell, code }: { readonly shell: 'consumer-mobile' | 'pro-mobile'; readonly code: string }) {
  const tab = nativeTabs(shell).find((x) => x.screen === code);
  return <EmptyScreen code={code} title={tab?.label ?? t('shell.empty_screen', { code })} />;
}

/** Estado da API pelo SDK gerado (T114). A base vem de EXPO_PUBLIC_API_BASE_URL (ex.: https://api.koovela.com). */
export function ApiStatus() {
  const q = useGetHealth({ query: { refetchInterval: 60_000, retry: false } });
  const state = q.isPending ? 'unknown' : q.data?.status === 200 ? (q.data.data.status === 'ok' ? 'ok' : q.data.data.status) : 'down';
  return (
    <Text accessibilityRole="text" accessibilityLiveRegion="polite" testID={`api-status-${state}`} style={styles.status}>
      {t(`shell.status_${state}`)}
    </Text>
  );
}

export function SdkProvider({
  children,
  baseUrl,
  accessToken,
  flagsStorage,
}: {
  readonly children: ReactNode;
  readonly baseUrl: string;
  readonly accessToken?: () => Promise<string | undefined>;
  /** Onde guardar o último valor das flags (o app passa o armazenamento seguro; T038). */
  readonly flagsStorage?: FlagStorage;
}) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } }));
  configureSdk({ baseUrl, ...(accessToken ? { accessToken } : {}) });
  // Spec 004 (T038): flags do app, atualizadas a cada 50 s e ao voltar ao primeiro plano.
  const [flags] = useState(() =>
    nativeFlags(sdkFlagsFetcher(), {
      storage: flagsStorage ?? memoryStorage(),
      onForeground: (cb) => void AppState.addEventListener('change', (s) => s === 'active' && cb()),
    }),
  );
  useEffect(() => {
    void flags.start();
    return () => flags.stop();
  }, [flags]);
  return (
    <QueryClientProvider client={client}>
      <FlagsProvider flags={flags}>
        <ExampleBanner />
        {children}
      </FlagsProvider>
    </QueryClientProvider>
  );
}

function memoryStorage(): FlagStorage {
  let v: string | null = null;
  return { get: async () => v, set: async (x) => void (v = x) };
}

function sdkFlagsFetcher(): FlagsFetcher {
  return async (etag) => {
    const r = await evaluateFlagsForClient(undefined, etag ? { headers: { 'if-none-match': etag } } : undefined);
    // O contrato declara o 304 sem corpo; o tipo gerado não o inclui na união.
    if ((r.status as number) === 304) return { status: 304 };
    if (r.status !== 200) throw new Error(`flags indisponíveis (${String(r.status)})`);
    return { status: 200, etag: r.headers.get('etag') ?? undefined, body: r.data };
  };
}

/** Faixa de exemplo atrás de `platform.example_banner` (spec 004, T039). */
export function ExampleBanner() {
  const on = useFlag('platform.example_banner');
  if (!on) return null;
  return (
    <View style={styles.banner} accessibilityRole="text" testID="example-banner">
      <Text style={styles.bannerText}>{t('flags.example_banner')}</Text>
    </View>
  );
}
export { LinkButton, OtpInput, TextField } from './auth.tsx';

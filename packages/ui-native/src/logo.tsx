import { tokens } from '@koovela/design-tokens';
import { brand, type LogoSymbolVariant, type LogoVariant } from '@koovela/design-tokens/brand';
import { t } from '@koovela/i18n';
import Svg, { Path } from 'react-native-svg';

/**
 * Logo e símbolo Koovela no app (Figma 01 · Marca; D56, REQ-FND-066). O desenho vem só de
 * packages/design-tokens/brand/ e as cores, dos tokens color.logo.*. Entrada própria (`@koovela/ui-native/logo`)
 * para que só o app que mostra o logo dependa do react-native-svg.
 */
const c = tokens.color;
const px = (v: string) => Number.parseFloat(v);

/** Cores de cada parte (palavra, anel 1, anel 2) por versão; as mesmas do styles.css do ui-web. */
export const LOGO_COLORS: Record<LogoVariant, readonly [string, string, string]> = {
  positive: [c.logo.wordmark, c.logo['ring-a'], c.logo['ring-b']],
  negative: [c.logo['on-dark'], c.logo['on-dark'], c.logo['ring-b-on-dark']],
  'mono-dark': [c.logo.wordmark, c.logo.wordmark, c.logo.wordmark],
  'mono-light': [c.text['on-brand'], c.text['on-brand'], c.text['on-brand']],
};
export const SYMBOL_COLORS: Record<LogoSymbolVariant, readonly [string, string]> = {
  positive: [c.logo['ring-a'], c.logo['ring-b']],
  negative: [c.logo['on-dark'], c.logo['ring-b-on-dark']],
};

const ratio = (viewBox: string) => {
  const [, , w, h] = viewBox.split(' ').map(Number);
  return (w ?? 1) / (h ?? 1);
};

export function Logo({ variant = 'positive', height = px(tokens.space['5']) }: { readonly variant?: LogoVariant; readonly height?: number }) {
  const { viewBox, wordmark, ringA, ringB } = brand.logo;
  const [w, a, b] = LOGO_COLORS[variant];
  return (
    <Svg viewBox={viewBox} height={height} width={height * ratio(viewBox)} accessible accessibilityRole="image" accessibilityLabel={t('shell.brand')}>
      <Path d={wordmark.d} fill={w} />
      <Path d={ringA.d} fill={a} fillRule="evenodd" clipRule="evenodd" />
      <Path d={ringB.d} fill={b} fillRule="evenodd" clipRule="evenodd" />
    </Svg>
  );
}

export function LogoSymbol({ variant = 'positive', size = px(tokens.space['6']) }: { readonly variant?: LogoSymbolVariant; readonly size?: number }) {
  const { viewBox, ringA, ringB } = brand.symbol;
  const [a, b] = SYMBOL_COLORS[variant];
  return (
    <Svg viewBox={viewBox} height={size} width={size} accessible accessibilityRole="image" accessibilityLabel={t('shell.brand')}>
      <Path d={ringA.d} fill={a} fillRule="evenodd" clipRule="evenodd" />
      <Path d={ringB.d} fill={b} fillRule="evenodd" clipRule="evenodd" />
    </Svg>
  );
}

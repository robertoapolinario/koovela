import { tokens } from '@koovela/design-tokens';
import { StyleSheet, Text as RNText, type TextProps } from 'react-native';
import { DM_SANS } from './fonts.ts';

/**
 * Texto dos apps: DM Sans 400 em text.primary por padrão (font/body do Figma). O React Native não tem fonte
 * global, então as telas usam este Text no lugar do de 'react-native'; o estilo da tela sobrepõe família e cor.
 */
export function Text({ style, ...rest }: TextProps) {
  return <RNText {...rest} style={[base.text, style]} />;
}

const base = StyleSheet.create({ text: { fontFamily: DM_SANS[400], color: tokens.color.text.primary } });

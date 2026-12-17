/**
 * DM Sans nos apps (token font.family.base; Figma font/*). Cada peso é uma família própria no React Native,
 * porque o Android não sintetiza peso em fonte carregada: o estilo usa a família do peso e dispensa fontWeight.
 */
export const DM_SANS: Readonly<Record<400 | 500 | 600 | 700, string>> = {
  400: 'DMSans_400Regular',
  500: 'DMSans_500Medium',
  600: 'DMSans_600SemiBold',
  700: 'DMSans_700Bold',
};

/** Família da DM Sans para um peso de token; pesos intermediários vão para o mais próximo abaixo. */
export function fontFamilyFor(weight: number): string {
  if (weight >= 700) return DM_SANS[700];
  if (weight >= 600) return DM_SANS[600];
  if (weight >= 500) return DM_SANS[500];
  return DM_SANS[400];
}

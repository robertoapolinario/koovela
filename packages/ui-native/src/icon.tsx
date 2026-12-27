import { ICON_PATHS, type IconName } from '@koovela/design-tokens/icons';
import Svg, { Path } from 'react-native-svg';

/**
 * Ícone no app (Figma 02 · Ícones, nó 2:2): os mesmos traçados da web, de packages/design-tokens/brand/icons.ts
 * (grade 24, contorno 1,8, pontas redondas). Entrada própria (`@koovela/ui-native/icon`), como o logo, para só
 * quem desenha ícone depender do react-native-svg. Decorativo: o rótulo fica no elemento que o contém.
 */
export function Icon({ name, color, size = 24, filled = false }: { readonly name: IconName; readonly color: string; readonly size?: number; readonly filled?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? color : 'none'} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" testID={`icon-${name}`}>
      {ICON_PATHS[name].map((d) => (
        <Path key={d} d={d} stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </Svg>
  );
}

export type { IconName };

import { ICON_PATHS, type IconName } from '@koovela/design-tokens/icons';

export type { IconName };

export interface IconProps {
  readonly name: IconName;
  /** Nome acessível. Sem ele o ícone é decorativo (aria-hidden), como quando acompanha um texto. */
  readonly label?: string;
  readonly className?: string;
}

/**
 * Ícone (Figma 02 · Fundamentos e componentes, Ícones). Traçados só de packages/design-tokens/brand/icons.ts
 * (D56): grade 24, contorno de 1,8, cor herdada do texto (currentColor) e tamanho pelo CSS (.kv-icon).
 */
export function Icon({ name, label, className }: IconProps) {
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <svg className={className ? `kv-icon ${className}` : 'kv-icon'} data-icon={name} viewBox="0 0 24 24" focusable="false" {...a11y}>
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

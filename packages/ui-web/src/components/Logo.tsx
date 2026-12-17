import { brand, type LogoSymbolVariant, type LogoVariant } from '@koovela/design-tokens/brand';
import { t } from '@koovela/i18n';

export interface LogoProps {
  /** positive: fundos claros (uso principal); negative: oliveira e fundos escuros; mono-dark/mono-light: uma cor. */
  readonly variant?: LogoVariant;
  readonly className?: string;
  /** Nome acessível; padrão "Koovela". Nos shells leva o nome do produto (Koovela Painel, Koovela Gestão). */
  readonly label?: string;
}

/**
 * Logo Koovela (Figma 01 · Marca; D56, REQ-FND-066). O desenho vem só de packages/design-tokens/brand/ e cada
 * parte é pintada pelos tokens color.logo.* no styles.css: nunca redesenhar, recolorir nem usar PNG.
 */
export function Logo({ variant = 'positive', className, label }: LogoProps) {
  const { viewBox, wordmark, ringA, ringB } = brand.logo;
  return (
    <svg className={className ? `kv-logo ${className}` : 'kv-logo'} data-variant={variant} viewBox={viewBox} role="img" aria-label={label ?? t('shell.brand')} focusable="false">
      <path className="kv-logo-wordmark" d={wordmark.d} />
      <path className="kv-logo-ring-a" d={ringA.d} fillRule="evenodd" clipRule="evenodd" />
      <path className="kv-logo-ring-b" d={ringB.d} fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

export interface LogoSymbolProps {
  readonly variant?: LogoSymbolVariant;
  readonly className?: string;
}

/** Símbolo Koovela (os dois anéis), para espaços abaixo de 96 px de largura; mínimo 16 px. */
export function LogoSymbol({ variant = 'positive', className }: LogoSymbolProps) {
  const { viewBox, ringA, ringB } = brand.symbol;
  return (
    <svg className={className ? `kv-logo-symbol ${className}` : 'kv-logo-symbol'} data-variant={variant} viewBox={viewBox} role="img" aria-label={t('shell.brand')} focusable="false">
      <path className="kv-logo-ring-a" d={ringA.d} fillRule="evenodd" clipRule="evenodd" />
      <path className="kv-logo-ring-b" d={ringB.d} fillRule="evenodd" clipRule="evenodd" />
    </svg>
  );
}

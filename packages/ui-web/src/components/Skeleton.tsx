import { t } from '@koovela/i18n';

export type SkeletonShape = 'line' | 'block' | 'card';

export interface SkeletonProps {
  readonly shape?: SkeletonShape;
  readonly className?: string;
}

/**
 * Esqueleto (Figma 101:239): estado carregando em linha, bloco ou cartão. O contêiner tem aria-busy e o texto
 * "Carregando…" só para leitor de tela; a animação some com prefers-reduced-motion.
 */
export function Skeleton({ shape = 'line', className }: SkeletonProps) {
  return (
    <div className={className ? `kv-skeleton ${className}` : 'kv-skeleton'} data-shape={shape} aria-busy="true">
      <span className="kv-visually-hidden">{t('ui.loading')}</span>
      {shape === 'card' ? (
        <>
          <span className="kv-skeleton-line" aria-hidden="true" />
          <span className="kv-skeleton-line" aria-hidden="true" />
          <span className="kv-skeleton-line" aria-hidden="true" />
        </>
      ) : null}
    </div>
  );
}

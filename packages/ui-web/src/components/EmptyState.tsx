import { useEffect, useRef, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon.tsx';

export interface EmptyStateProps {
  readonly icon?: IconName;
  readonly title: string;
  readonly children?: ReactNode;
  /** Ação principal (normalmente um <Button>). */
  readonly action?: ReactNode;
  /** Leva o foco ao título ao entrar no estado (ex.: depois de uma busca sem resultado). */
  readonly autoFocus?: boolean;
  readonly className?: string;
}

/**
 * Tela vazia (Figma 101:374): estados vazio, sem permissão (ícone lock) e link inválido. O título é o h2 da
 * região. Diferente de EmptyScreen, que é o marcador de tela ainda não construída (REQ-FND-063).
 */
export function EmptyState({ icon = 'wallet', title, children, action, autoFocus = false, className }: EmptyStateProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (autoFocus) heading.current?.focus();
  }, [autoFocus]);
  return (
    <section className={className ? `kv-empty-state ${className}` : 'kv-empty-state'}>
      <span className="kv-empty-state-icon">
        <Icon name={icon} />
      </span>
      <h2 ref={heading} tabIndex={-1}>
        {title}
      </h2>
      {children ? <div className="kv-empty-state-text">{children}</div> : null}
      {action ?? null}
    </section>
  );
}
